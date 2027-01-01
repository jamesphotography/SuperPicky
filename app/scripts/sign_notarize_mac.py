#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SuperPicky 5.0 macOS 发布签名 + 安装包 + 公证 / macOS release signing, installer and notarization.

用法 / Usage:
    python3 scripts/sign_notarize_mac.py \
        --app target/release/bundle/macos/SuperPicky.app \
        --identity "Developer ID Application: James Zhen Yu (JWR6FDB52H)" \
        --installer-identity "Developer ID Installer: James Zhen Yu (JWR6FDB52H)" \
        [--notary-profile superpicky | --notary-env] [--out-dir DIR]

    摄影版 / Viewer edition: 加 `--edition viewer`，输出 .dmg，不需要安装器证书和引擎
    / add `--edition viewer`; makes a .dmg and needs neither the installer certificate nor the engine

前提 / Prerequisite:
    `.app` 已由 `TURBOJPEG_SOURCE=vendor TURBOJPEG_STATIC=1 pnpm tauri build --bundles app
    --features vendor-turbojpeg` 构建（静态链接 libjpeg-turbo，见 check_no_local_libs），并已用 `scripts/embed-engine.sh`
    放入 `Contents/Resources/engine/SuperPickyEngine/`（该脚本只做 ad-hoc 签名）。
    The `.app` was built with vendor-turbojpeg (static libjpeg-turbo) and the engine embedded
    with `scripts/embed-engine.sh` (which only signs ad-hoc).

签名顺序（从里到外，与 4.x 已公证通过的 build_release_mac.py 一致）:
    1. 引擎目录里所有 Mach-O / 可执行文件（.dylib/.so/可执行位），由深到浅，
       hardened runtime + 时间戳，不带权限；符号链接跳过（签它的目标即可）。
    2. 引擎主程序 SuperPickyEngine：带 `src-tauri/entitlements/engine.plist`。
       权限按可执行文件生效，PyInstaller 需要的几项只有引擎需要。
    3. 外壳主程序 Contents/MacOS/*：hardened runtime，不带权限。
    4. 整个 .app（封存 Resources 的哈希，必须最后签）。
    然后 `codesign --verify --deep --strict`、生成带引导页面的 .pkg
    （模板在 packaging/mac/）并用安装器证书签名、
    `notarytool submit --wait`、装订票据、`spctl` 评估。

Signing order (inside out, same as the notarized 4.x build_release_mac.py):
    1. Every Mach-O / executable file in the engine directory, deepest first,
       hardened runtime + timestamp, no entitlements; symlinks are skipped.
    2. The engine executable SuperPickyEngine with `src-tauri/entitlements/engine.plist`
       (entitlements are per executable; only the engine needs PyInstaller's set).
    3. The shell binaries in Contents/MacOS: hardened runtime, no entitlements.
    4. The whole .app last (it seals the hashes of Resources).
    Then verify, build a guided .pkg (templates in packaging/mac/), sign it with the
    installer certificate, notarize, staple, spctl.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import List, Sequence

SCRIPT_DIR = Path(__file__).resolve().parent
APP_ROOT = SCRIPT_DIR.parent
ENGINE_ENTITLEMENTS = APP_ROOT / "src-tauri" / "entitlements" / "engine.plist"
APP_ENTITLEMENTS = APP_ROOT / "src-tauri" / "entitlements" / "app.plist"
PACKAGING_DIR = APP_ROOT / "packaging" / "mac"
BUNDLE_ID = "com.jamesphotography.superpicky"
ENGINE_REL = Path("Contents/Resources/engine/SuperPickyEngine")

# Mach-O 魔数（含 fat/universal）/ Mach-O magic numbers (thin and fat)
_MACHO_MAGIC = {
    b"\xfe\xed\xfa\xce", b"\xce\xfa\xed\xfe",
    b"\xfe\xed\xfa\xcf", b"\xcf\xfa\xed\xfe",
    b"\xca\xfe\xba\xbe", b"\xbe\xba\xfe\xca",
}


# 苹果时间戳服务偶发不可用时 codesign 的报错 / codesign errors when Apple's timestamp service is down.
TIMESTAMP_ERRORS = ("timestamp service is not available", "a timestamp was expected")


def run_retry(
    cmd: Sequence[str], label: str, transient: Sequence[str] | None = None,
    *, attempts: int = 5, timeout: int = 600, show: bool = True,
) -> subprocess.CompletedProcess:
    """
    运行依赖外部服务的命令，偶发故障时等一会儿重试（10、20、30…秒）。

    参数:
    cmd (Sequence[str]): 命令及参数
    label (str): 日志里显示的步骤名
    transient (Sequence[str] | None): 输出含其中任一文字（小写）才重试；None 表示任何失败都重试
    attempts (int): 最多尝试次数
    timeout (int): 每次的超时秒数
    show (bool): 是否打印命令；命令含密码时必须为 False

    返回:
    subprocess.CompletedProcess: 成功时的结果

    异常:
    SystemExit: 不属于偶发故障，或重试用尽

    Run a command that depends on an outside service, waiting and retrying on sporadic
    failures. `transient` limits retries to matching output (lower case); None retries any
    failure. `show` must be False when the command contains a password.
    """
    for attempt in range(1, attempts + 1):
        if show:
            print(f"[{label}] {' '.join(cmd)}", flush=True)
        try:
            result = subprocess.run(list(cmd), text=True, capture_output=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            # 不往外抛：异常信息里带完整命令（可能有密码）/ The exception text holds the full command.
            output, code = f"timed out after {timeout}s", -1
        else:
            if result.returncode == 0:
                return result
            output, code = result.stdout + result.stderr, result.returncode
        sys.stderr.write(f"[{label}] {attempt}/{attempts}: {output}\n")
        if transient is not None and not any(t in output.lower() for t in transient):
            break
        if attempt < attempts:
            time.sleep(10 * attempt)
    raise SystemExit(f"[{label}] 失败 / failed, exit {code}")


def run(cmd: Sequence[str], label: str, timeout: int = 600) -> subprocess.CompletedProcess:
    """
    运行外部命令，失败时打印输出并退出。

    参数:
    cmd (Sequence[str]): 命令及参数
    label (str): 日志里显示的步骤名
    timeout (int): 超时秒数，防止外部命令无限挂起

    返回:
    subprocess.CompletedProcess: 成功时的结果

    Run an external command; print its output and exit on failure.
    """
    print(f"[{label}] {' '.join(cmd)}", flush=True)
    result = subprocess.run(list(cmd), text=True, capture_output=True, timeout=timeout)
    if result.returncode != 0:
        sys.stderr.write(result.stdout + result.stderr)
        raise SystemExit(f"[{label}] 失败 / failed, exit {result.returncode}")
    return result


def is_signable(path: Path) -> bool:
    """
    判断文件是否需要单独签名：Mach-O 文件，或带可执行位的文件（脚本等，4.x 同样签）。

    参数:
    path (Path): 普通文件（非符号链接）

    返回:
    bool: 需要签名时为 True

    Whether a regular file needs its own signature: Mach-O, or an executable file.
    """
    if path.suffix in {".dylib", ".so"}:
        return True
    try:
        with open(path, "rb") as fh:
            if fh.read(4) in _MACHO_MAGIC:
                return True
    except OSError:
        return False
    return os.access(path, os.X_OK)


def collect_engine_files(engine_dir: Path) -> List[Path]:
    """
    列出引擎目录里要签名的文件，由深到浅排序，跳过符号链接。

    参数:
    engine_dir (Path): Contents/Resources/engine/SuperPickyEngine

    返回:
    list[Path]: 待签名文件

    List the engine files to sign, deepest first, skipping symlinks.
    """
    files = [
        p for p in engine_dir.rglob("*")
        if p.is_file() and not p.is_symlink() and is_signable(p)
    ]
    files.sort(key=lambda p: len(p.parts), reverse=True)
    return files


_LOCAL_LIB_PREFIXES = ("/opt/homebrew/", "/usr/local/", "/Users/", "/Library/Frameworks/", "/opt/local/")


def check_no_local_libs(app: Path) -> None:
    """
    检查包内所有 Mach-O 都不依赖构建机本地的动态库（Homebrew、/usr/local 等）。

    2026-12-19 实测：外壳默认按 pkg-config 动态链接 Homebrew 的 libturbojpeg，
    签名版在 hardened runtime 下因 Team ID 不同被 dyld 拒绝加载，启动即崩；
    没装 Homebrew jpeg-turbo 的用户机器上不签名也同样打不开。发布构建必须带
    `TURBOJPEG_SOURCE=vendor TURBOJPEG_STATIC=1 ... --features vendor-turbojpeg`。

    参数:
    app (Path): SuperPicky.app

    异常:
    SystemExit: 发现依赖本地库的文件时退出并列出

    Ensure no Mach-O in the bundle links a build-machine library (Homebrew,
    /usr/local, ...). Seen 2026-12-19: the shell linked Homebrew's libturbojpeg via
    pkg-config and crashed at launch once signed (different Team ID); it would also
    fail on any machine without Homebrew. Release builds must use vendor-turbojpeg.
    """
    targets = [p for p in (app / "Contents" / "MacOS").iterdir() if p.is_file()]
    targets += collect_engine_files(app / ENGINE_REL)
    bad: List[str] = []
    for path in targets:
        result = subprocess.run(["otool", "-L", str(path)], text=True, capture_output=True)
        if result.returncode != 0:
            continue  # 不是 Mach-O（脚本等）/ not Mach-O (scripts etc.)
        for line in result.stdout.splitlines()[1:]:
            dep = line.strip().split(" (", 1)[0]
            if dep.startswith(_LOCAL_LIB_PREFIXES):
                bad.append(f"{path.relative_to(app)} -> {dep}")
    if bad:
        raise SystemExit(
            "以下文件依赖构建机本地动态库，用户机器上会打不开 / "
            "files link build-machine libraries:\n  " + "\n  ".join(bad) +
            "\n外壳请用 TURBOJPEG_SOURCE=vendor TURBOJPEG_STATIC=1 pnpm tauri build "
            "--bundles app --features vendor-turbojpeg 重新构建"
        )
    print(f"[deps] {len(targets)} 个文件无本地库依赖 / no build-machine libs", flush=True)


def codesign(path: Path, identity: str, entitlements: Path | None = None) -> None:
    """
    用 Developer ID 签一个路径：hardened runtime + 安全时间戳。

    Sign one path with Developer ID, hardened runtime and a secure timestamp.
    """
    cmd = ["codesign", "--force", "--timestamp", "--options", "runtime", "--sign", identity]
    if entitlements is not None:
        cmd += ["--entitlements", str(entitlements)]
    cmd.append(str(path))
    run_retry(cmd, f"codesign {path.name}", TIMESTAMP_ERRORS, timeout=300, show=False)


def sign_app(app: Path, identity: str) -> None:
    """
    按从里到外的顺序签整个 .app，并做严格校验。

    参数:
    app (Path): SuperPicky.app
    identity (str): Developer ID Application 证书名

    Sign the whole .app inside out and verify strictly.
    """
    engine_dir = app / ENGINE_REL
    engine_exe = engine_dir / "SuperPickyEngine"
    if not engine_exe.is_file():
        raise SystemExit(f"引擎不存在，先运行 embed-engine.sh / engine missing: {engine_exe}")

    files = collect_engine_files(engine_dir)
    print(f"[sign] 引擎内待签文件 / engine files to sign: {len(files)}", flush=True)
    for i, path in enumerate(files, 1):
        if path == engine_exe:
            continue
        codesign(path, identity)
        if i % 100 == 0:
            print(f"[sign] {i}/{len(files)}", flush=True)
    codesign(engine_exe, identity, ENGINE_ENTITLEMENTS)

    for exe in sorted((app / "Contents" / "MacOS").iterdir()):
        if exe.is_file() and not exe.is_symlink():
            codesign(exe, identity, APP_ENTITLEMENTS)
    codesign(app, identity, APP_ENTITLEMENTS)

    run(["codesign", "--verify", "--deep", "--strict", "--verbose=2", str(app)], "verify")
    out = run(["codesign", "-d", "--entitlements", "-", "--xml", str(engine_exe)], "engine entitlements")
    if "disable-library-validation" not in out.stdout + out.stderr:
        raise SystemExit("引擎权限没写进签名 / engine entitlements missing")
    app_out = run(["codesign", "-d", "--entitlements", "-", "--xml", str(app)], "app entitlements")
    if "automation.apple-events" not in app_out.stdout + app_out.stderr:
        raise SystemExit("主程序 Apple Events 权限没写进签名 / app Apple Events entitlement missing")


def sign_viewer_app(app: Path, identity: str) -> None:
    """
    签摄影版：没有引擎，也不需要任何权限。

    参数:
    app (Path): SuperPicky Photo.app
    identity (str): Developer ID Application 证书名

    异常:
    SystemExit: 签名失败，或签名里带了「控制其他程序」的权限

    Sign the viewer: it has no engine and needs no entitlements. Fails when the signature
    carries the permission to control other apps.
    """
    for exe in sorted((app / "Contents" / "MacOS").iterdir()):
        if exe.is_file() and not exe.is_symlink():
            codesign(exe, identity)
    codesign(app, identity)
    run(["codesign", "--verify", "--deep", "--strict", "--verbose=2", str(app)], "verify")
    out = run(["codesign", "-d", "--entitlements", "-", "--xml", str(app)], "entitlements")
    if "automation.apple-events" in out.stdout + out.stderr:
        raise SystemExit("摄影版不该有控制其他程序的权限 / the viewer must not have the Apple Events entitlement")


def build_dmg(app: Path, out_dir: Path, version: str, identity: str) -> Path:
    """
    把已签名的 .app 做成带「应用程序」快捷方式的 .dmg 并签名。

    参数:
    app (Path): 已签名的 .app
    out_dir (Path): 输出目录
    version (str): 版本号
    identity (str): Developer ID Application 证书名

    返回:
    Path: dmg 路径

    Put the signed .app into a .dmg with an Applications shortcut, and sign it.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    commit = run(["git", "-C", str(APP_ROOT), "rev-parse", "--short=7", "HEAD"], "git").stdout.strip()
    dmg = out_dir / f"SuperPicky_Photo_v{version}_arm64_{commit}.dmg"
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp) / "dmg"
        stage.mkdir()
        run(["ditto", str(app), str(stage / app.name)], "stage")
        (stage / "Applications").symlink_to("/Applications")
        # 系统偶尔占用刚建好的映像，重试即可 / macOS sometimes holds the new image for a moment.
        run_retry(["hdiutil", "create", "-volname", app.stem, "-srcfolder", str(stage), "-fs", "HFS+",
                   "-format", "UDZO", "-ov", str(dmg)], "dmg", ("resource busy",))
    codesign(dmg, identity)
    run(["codesign", "--verify", "--strict", str(dmg)], "verify dmg")
    return dmg


def render_pkg_files(work: Path, version: str, component_pkg: str) -> None:
    """
    把 app/packaging/mac 的模板填好，放进 work（distribution.xml 与 resources/）。

    参数:
    work (Path): 临时目录
    version (str): 版本号
    component_pkg (str): 组件包文件名

    Fill in the templates from app/packaging/mac and put them in `work`
    (distribution.xml and resources/).
    """
    values = {
        "__VERSION__": version,
        "__BUNDLE_ID__": BUNDLE_ID,
        "__COMPONENT_PKG__": component_pkg,
        "__STYLE__": (PACKAGING_DIR / "style.css").read_text(encoding="utf-8"),
    }

    def render(src: Path, dst: Path) -> None:
        text = src.read_text(encoding="utf-8")
        for key, value in values.items():
            text = text.replace(key, value)
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(text, encoding="utf-8")

    render(PACKAGING_DIR / "distribution.xml", work / "distribution.xml")
    for page in PACKAGING_DIR.glob("*.lproj/*.html"):
        render(page, work / "resources" / page.parent.name / page.name)
    shutil.copy2(APP_ROOT.parent / "LICENSE", work / "resources" / "LICENSE")


def sign_pkg(unsigned: Path, pkg: Path, identity: str) -> None:
    """
    用 Developer ID Installer 证书签安装包。

    CI 设 INSTALLER_P12 / INSTALLER_P12_PASSWORD_FILE，用 rcodesign 直接读 .p12：GitHub 机器上
    productsign 取私钥时会一直等钥匙串授权，没人能点，任务会挂到超时（4.3.0 实测）。
    本机用钥匙串里的证书和 productsign。

    参数:
    unsigned (Path): 未签名的安装包
    pkg (Path): 输出路径
    identity (str): 钥匙串里的证书名；CI 可为空

    异常:
    SystemExit: 两种证书都没给，或签名失败

    Sign with the Developer ID Installer certificate. CI sets INSTALLER_P12 and
    INSTALLER_P12_PASSWORD_FILE and uses rcodesign on the .p12 directly, because productsign
    waits forever for a keychain prompt on GitHub runners. Locally productsign uses the keychain.
    """
    p12 = os.environ.get("INSTALLER_P12", "").strip()
    if p12:
        shutil.copy2(unsigned, pkg)
        run_retry(["rcodesign", "sign", "--p12-file", p12, "--p12-password-file",
                   os.environ["INSTALLER_P12_PASSWORD_FILE"], str(pkg)], "sign pkg", attempts=3)
    elif identity:
        run_retry(["productsign", "--timestamp", "--sign", identity, str(unsigned), str(pkg)],
                  "sign pkg", TIMESTAMP_ERRORS, timeout=300)
    else:
        raise SystemExit("缺少安装器证书（--installer-identity 或 INSTALLER_P12）/ no installer certificate")
    out = run(["pkgutil", "--check-signature", str(pkg)], "verify pkg").stdout
    if "Developer ID Installer" not in out:
        raise SystemExit(f"安装包不是用 Developer ID Installer 签的 / wrong certificate:\n{out}")


def build_pkg(app: Path, out_dir: Path, version: str, installer_identity: str, suffix: str = "") -> Path:
    """
    把已签名的 .app 做成带引导页面的安装包（.pkg）并签名。

    参数:
    app (Path): 已签名的 .app
    out_dir (Path): 输出目录
    version (str): 版本号
    installer_identity (str): 钥匙串里的 Developer ID Installer 证书名；CI 用环境变量时留空
    suffix (str): 文件名后缀，如 "-update"

    返回:
    Path: 安装包路径

    Wrap the signed .app in a guided installer package (.pkg) and sign it.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    commit = run(["git", "-C", str(APP_ROOT), "rev-parse", "--short=7", "HEAD"], "git").stdout.strip()
    pkg = out_dir / f"SuperPicky_v{version}_arm64_{commit}{suffix}.pkg"
    pkg.unlink(missing_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        root = work / "root" / "Applications"
        root.mkdir(parents=True)
        run(["ditto", str(app), str(root / app.name)], "stage")
        component = work / "SuperPicky-component.pkg"
        # 默认是旧格式（gzip）；新格式实测把更新包从 127 MB 压到 87 MB。它要求 macOS 12 以上，
        # 安装器本就只允许 15 以上；pkgbuild 要同时给 --min-os-version 才认。
        # The default is the legacy (gzip) format; the modern one cut the update package from 127 MB
        # to 87 MB as measured. It needs macOS 12+ (the installer already requires 15), and pkgbuild
        # only accepts it together with --min-os-version.
        run(["pkgbuild", "--compression", "latest", "--min-os-version", "12.0",
             "--root", str(work / "root"), "--scripts", str(PACKAGING_DIR / "scripts"),
             "--component-plist", str(PACKAGING_DIR / "component.plist"), "--identifier", BUNDLE_ID,
             "--version", version, "--install-location", "/", str(component)], "pkgbuild", timeout=1800)
        render_pkg_files(work, version, component.name)
        unsigned = work / "unsigned.pkg"
        run(["productbuild", "--distribution", str(work / "distribution.xml"), "--resources",
             str(work / "resources"), "--package-path", str(work), str(unsigned)], "productbuild", timeout=1800)
        sign_pkg(unsigned, pkg, installer_identity)
    return pkg


NOTARY_ENV = ("NOTARY_APPLE_ID", "NOTARY_TEAM_ID", "NOTARY_PASSWORD")


def notary_auth(profile: str, from_env: bool) -> list[str]:
    """
    notarytool 的认证参数：本机用钥匙串 profile，CI 用环境变量。

    参数:
    profile (str): `xcrun notarytool store-credentials` 存的钥匙串 profile 名（本机）
    from_env (bool): True 时从 NOTARY_APPLE_ID / NOTARY_TEAM_ID / NOTARY_PASSWORD 读取（CI）

    返回:
    list[str]: 追加到 notarytool 命令后的认证参数（含密码，不得打印）

    异常:
    SystemExit: 选了环境变量但缺任何一项

    notarytool auth arguments: a keychain profile locally, environment variables in CI.
    The result contains the password and must never be printed.
    """
    if not from_env:
        return ["--keychain-profile", profile]
    values = {name: os.environ.get(name, "").strip() for name in NOTARY_ENV}
    missing = [name for name, value in values.items() if not value]
    if missing:
        raise SystemExit(f"缺少公证环境变量 / missing notary env vars: {', '.join(missing)}")
    return ["--apple-id", values["NOTARY_APPLE_ID"], "--team-id", values["NOTARY_TEAM_ID"],
            "--password", values["NOTARY_PASSWORD"]]


# 等待公证时的网络故障（输出转小写后匹配）/ Network failures while waiting, matched in lower case.
NOTARY_NETWORK_ERRORS = ("internet connection", "network", "timed out", "could not connect", "connection was lost",
                         "httperror", "statuscode: 5", "nsurlerrordomain")


def notarize(pkg: Path, auth: list[str]) -> None:
    """
    提交公证并等待结果，通过后装订票据。

    提交和等待分开：等待时断网只重新等待同一个编号，不重复上传。被苹果拒绝时立即失败，
    并打印苹果给出的原因。

    参数:
    pkg (Path): 已签名的安装包（.pkg 或 .dmg）
    auth (list[str]): notary_auth() 给的认证参数（含密码，不打印命令）

    异常:
    SystemExit: 提交失败、被拒绝或重试用尽

    Submit for notarization, wait, then staple the ticket. Submitting and waiting are separate,
    so a lost connection only waits again for the same id instead of uploading twice. A
    rejection fails at once and prints Apple's log.
    """
    submitted = run_retry(["xcrun", "notarytool", "submit", str(pkg), *auth, "--no-wait",
                           "--output-format", "json"], "notary submit", attempts=3, timeout=1800, show=False)
    sub_id = str(json.loads(submitted.stdout)["id"])
    print(f"[notary] {pkg.name}: {sub_id}", flush=True)
    waited = run_retry(["xcrun", "notarytool", "wait", sub_id, *auth, "--timeout", "45m"],
                       "notary wait", NOTARY_NETWORK_ERRORS, timeout=3000, show=False)
    print(waited.stdout, flush=True)
    if "status: Accepted" not in waited.stdout:
        log = subprocess.run(["xcrun", "notarytool", "log", sub_id, *auth],
                             text=True, capture_output=True, timeout=300)
        print(log.stdout + log.stderr, flush=True)
        raise SystemExit("公证未通过，原因见上 / notarization not accepted, see the log above")
    # 刚通过时票据可能还没同步到 CDN / A fresh ticket may not have reached the CDN yet.
    run_retry(["xcrun", "stapler", "staple", str(pkg)], "staple")
    run(["xcrun", "stapler", "validate", str(pkg)], "staple validate")
    kind = ["open", "--context", "context:primary-signature"] if pkg.suffix == ".dmg" else ["install"]
    run(["spctl", "-a", "-t", *kind, "-vv", str(pkg)], "spctl")


def main() -> None:
    """命令行入口 / CLI entry point."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    parser.add_argument("--app", required=True, type=Path)
    parser.add_argument("--identity", required=True)
    parser.add_argument("--edition", choices=("superpicky", "viewer"), default="superpicky",
                        help="viewer = 摄影版，输出 .dmg / viewer makes a .dmg")
    parser.add_argument("--installer-identity", default="",
                        help="Developer ID Installer 证书名（本机）；CI 用 INSTALLER_P12 环境变量"
                             " / installer certificate name (local); CI uses INSTALLER_P12")
    parser.add_argument("--notary-profile", default="")
    parser.add_argument("--notary-env", action="store_true",
                        help="从 NOTARY_APPLE_ID / NOTARY_TEAM_ID / NOTARY_PASSWORD 读公证凭据（CI）"
                             " / read notary credentials from env (CI)")
    parser.add_argument("--out-dir", type=Path, default=APP_ROOT / "target" / "release" / "dist")
    parser.add_argument("--version", default="")
    parser.add_argument("--name-suffix", default="",
                        help="安装包文件名后缀，轻量更新包用 -update / package name suffix, -update for update packages")
    args = parser.parse_args()

    app = args.app.resolve()
    if not (app / "Contents" / "Info.plist").is_file():
        raise SystemExit(f"不是 .app / not an app bundle: {app}")
    version = args.version or run(
        ["/usr/libexec/PlistBuddy", "-c", "Print CFBundleShortVersionString",
         str(app / "Contents" / "Info.plist")], "version").stdout.strip()

    # 先校验凭据齐全，免得签完、做完安装包才发现缺项 / Check credentials before the slow steps.
    notarizing = bool(args.notary_profile) or args.notary_env
    auth = notary_auth(args.notary_profile, args.notary_env) if notarizing else []

    check_no_local_libs(app)
    if args.edition == "viewer":
        sign_viewer_app(app, args.identity)
        pkg = build_dmg(app, args.out_dir, version, args.identity)
    else:
        sign_app(app, args.identity)
        pkg = build_pkg(app, args.out_dir, version, args.installer_identity, args.name_suffix)
    print(f"[pkg] {pkg} ({pkg.stat().st_size / 1e6:.0f} MB)", flush=True)
    if notarizing:
        # 只需公证一次：安装器装出来的 .app 没有隔离标记，首次打开不查票据；
        # 票据装订在 .pkg 上，离线也能安装。
        # One pass is enough: an app laid down by Installer is not quarantined, so its first
        # launch needs no ticket; the ticket is stapled to the .pkg for offline installs.
        notarize(pkg, auth)
        print(f"[done] 已公证并装订 / notarized and stapled: {pkg}", flush=True)
    else:
        print("[done] 已签名，未公证（未给 --notary-profile / --notary-env）/ signed, not notarized", flush=True)


if __name__ == "__main__":
    if shutil.which("codesign") is None:
        raise SystemExit("需要 macOS 的 codesign / requires macOS codesign")
    main()

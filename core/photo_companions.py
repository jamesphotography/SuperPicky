# -*- coding: utf-8 -*-
"""
一张照片的附属文件：.xmp 边车、同名 JPG、DxO PhotoLab 的 .dop 修图文件。

搬照片的几处（整理、连拍、改星级、改鸟种）共用这里，免得各写一份扩展名清单、漏搬一种。
返回的都是磁盘上的真实文件名：在不分大小写的磁盘上拿「A.jpg」去搬「A.JPG」，
会把用户的文件名改掉。

A photo's companion files: the .xmp sidecar, the same-name JPG and DxO PhotoLab's
.dop edits. Shared by everything that moves photos (organizing, bursts, new stars,
new species). Names are the real ones on disk: moving "A.JPG" as "A.jpg" on a
case-insensitive disk would rename the user's file.
"""
from __future__ import annotations

import os
from typing import List, Optional

_DOP = ".dop"
_JPEG_EXTS = (".jpg", ".jpeg", ".JPG", ".JPEG")


def is_dop(filename: str) -> bool:
    """
    是不是 DxO 的修图文件（A.NEF.dop）。/ Whether this is a DxO edit file (A.NEF.dop).
    """
    return filename.lower().endswith(_DOP)


def photo_stem(filename: str) -> str:
    """
    文件属于哪张照片：A.NEF、A.xmp、A.NEF.dop 都是 A。
    Which photo a file belongs to: A.NEF, A.xmp and A.NEF.dop are all A.
    """
    if is_dop(filename):
        filename = filename[:-len(_DOP)]
    return os.path.splitext(filename)[0]


class FolderFiles:
    """
    一个文件夹的文件名快照，查找时给出磁盘上的真实名字。

    整理时一个文件夹有几千张，只列一次目录。
    A folder's file names, looked up by their real name on disk; listed once,
    since organizing asks about thousands of photos.
    """

    def __init__(self, folder: str) -> None:
        self.folder = folder
        try:
            names = os.listdir(folder)
        except OSError:
            names = []
        self._names = set(names)
        self._by_lower = {n.lower(): n for n in names}

    def find(self, name: str) -> Optional[str]:
        """
        文件在磁盘上的真实名字，没有这个文件时为 None。

        参数:
        name (str): 要找的文件名，大小写不一定准

        返回:
        Optional[str]: 真实文件名

        The file's real name on disk, None when there is no such file.
        """
        if name in self._names:
            return name
        # 分大小写的磁盘上 a.jpg 与 A.JPG 是两张照片，让系统来认
        # On a case-sensitive disk a.jpg and A.JPG are two photos: let the system decide
        if os.path.exists(os.path.join(self.folder, name)):
            return self._by_lower.get(name.lower(), name)
        return None

    def xmp(self, stem: str) -> Optional[str]:
        """这张照片的 .xmp 边车 / the photo's .xmp sidecar."""
        return self.find(stem + ".xmp")

    def jpeg(self, stem: str) -> Optional[str]:
        """这张照片的同名 JPG（只取一个）/ the photo's same-name JPG, one only."""
        for ext in _JPEG_EXTS:
            found = self.find(stem + ext)
            if found:
                return found
        return None

    def dop(self, filename: str) -> Optional[str]:
        """某个图片文件的 DxO 修图文件 / the DxO edits of one image file."""
        return self.find(filename + _DOP)


def companion_files(image_path: str) -> List[str]:
    """
    一张照片除本体外要一起搬的文件。

    参数:
    image_path (str): 照片本体的路径，本体可以已经搬走

    返回:
    List[str]: .xmp、同名 JPG、本体和 JPG 的 .dop 的完整路径，只含存在的

    What moves along with a photo besides the photo itself, existing files only.
    The photo itself may already be gone.
    """
    folder, name = os.path.split(image_path)
    files = FolderFiles(folder)
    stem = os.path.splitext(name)[0]
    jpeg = files.jpeg(stem)
    if jpeg and jpeg.lower() == name.lower():
        jpeg = None  # 本体就是这张 JPG / the photo is that JPG
    found = [files.xmp(stem), jpeg, files.dop(name), files.dop(jpeg) if jpeg else None]
    return [os.path.join(folder, n) for n in found if n]

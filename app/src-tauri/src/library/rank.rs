//! 跨文件夹的综合分：公式与引擎 `core/rating_quota.py` 一致，只是排名的范围从「一次选片」换成
//! 「用户全部的鸟片」。引擎公式变了，这里要跟着改（`RATING_FORMULA` 现为 2）。
//!
//! The score across folders: the engine's formula (`core/rating_quota.py`, `RATING_FORMULA` 2), with
//! all of the user's bird photos as the field instead of one cull. Keep the two in step.

/// 美学占比，引擎的默认值；各次选片的设置可能不同，跨文件夹要用同一个。
/// Share of aesthetics, the engine's default: one value for all folders, whatever each cull used.
const W_TOPIQ: f64 = 0.35;
const MIN_CONFIDENCE: f64 = 0.50;
const MIN_SHARPNESS: f64 = 100.0;
const MIN_TOPIQ: f64 = 3.5;
const KEYPOINT_VIS_MIN: f64 = 0.3;

/// `report.db` 里的原始测量值 / What `report.db` measured for a photo.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Measures {
    pub head_sharp: Option<f64>,
    pub iso: Option<f64>,
    /// 两只眼睛里更清楚的那只 / The better of the two eyes.
    pub eye: f64,
    pub beak: f64,
    pub confidence: f64,
    /// 美学原始分 / Raw aesthetics score.
    pub topiq: Option<f64>,
    pub flying: bool,
    pub focus: Option<String>,
    pub exposure: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Score {
    /// 过了引擎的硬门槛；没过的一律排在后面 / Passed the engine's gates; the rest always come after.
    pub passes: bool,
    pub q: f64,
}

impl Measures {
    /// 评星用的头部锐度：高感光度的噪点会抬高锐度，每翻一倍 ISO 扣 5%（`core/iso_sharpness.py`）。
    /// Head sharpness as rated: less 5% per ISO doubling above 800, as noise inflates it.
    pub fn sharpness(&self) -> Option<f64> {
        let factor = match self.iso {
            Some(iso) if iso > 800.0 => (1.0 - 0.05 * (iso / 800.0).log2()).max(0.5),
            _ => 1.0,
        };
        self.head_sharp.map(|s| s * factor)
    }

    fn passes(&self) -> bool {
        self.confidence >= MIN_CONFIDENCE
            && (self.eye >= KEYPOINT_VIS_MIN || self.beak >= KEYPOINT_VIS_MIN)
            && self.sharpness().is_some_and(|s| s >= MIN_SHARPNESS)
            && self.topiq.is_none_or(|t| t >= MIN_TOPIQ)
    }
}

/// `v` 在 `field`（已排序）里的百分位，0–1 / Percentile of `v` in the sorted `field`.
fn percentile(field: &[f64], v: f64) -> f64 {
    if field.is_empty() { 0.0 } else { field.partition_point(|x| *x < v) as f64 / field.len() as f64 }
}

/// 每张照片的分数，顺序与 `photos` 相同 / One score per photo, in the order of `photos`.
pub fn scores(photos: &[Measures]) -> Vec<Score> {
    let parts: [fn(&Measures) -> f64; 5] = [
        |m| m.sharpness().unwrap_or(0.0),
        |m| m.eye,
        |m| m.beak,
        |m| (m.confidence * 100.0).round() / 100.0,
        |m| m.topiq.unwrap_or(0.0),
    ];
    let fields = parts.map(|part| {
        let mut field: Vec<f64> = photos.iter().filter(|m| m.passes()).map(part).collect();
        field.sort_by(f64::total_cmp);
        field
    });
    photos
        .iter()
        .map(|m| {
            let pct = |i: usize| percentile(&fields[i], parts[i](m));
            let mut q = (1.0 - W_TOPIQ) * (0..4).map(pct).sum::<f64>() / 4.0 + W_TOPIQ * pct(4);
            if m.flying {
                q += 0.06;
            }
            match m.focus.as_deref() {
                Some("BEST") => q += 0.04,
                Some("WORST") => q -= 0.06,
                _ => {}
            }
            let exposure = m.exposure.as_deref().unwrap_or("").trim().to_ascii_lowercase();
            if !matches!(&*exposure, "" | "normal" | "ok" | "none") {
                q -= 0.06;
            }
            Score { passes: m.passes(), q }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn photo(sharp: f64, eye: f64, beak: f64, confidence: f64, topiq: f64) -> Measures {
        Measures { head_sharp: Some(sharp), eye, beak, confidence, topiq: Some(topiq), ..Default::default() }
    }

    /// 数值由引擎的 `compute_q` 算出 / The numbers come from the engine's `compute_q`.
    #[test]
    fn scores_match_the_engine() {
        let photos = [
            Measures { iso: Some(3200.0), flying: true, focus: Some("BEST".into()), ..photo(800.0, 0.99, 0.95, 0.93, 5.5) },
            photo(400.0, 0.90, 0.99, 0.91, 6.1),
            Measures { focus: Some("WORST".into()), exposure: Some("overexposed".into()), ..photo(650.0, 0.95, 0.97, 0.90, 4.8) },
            // Too soft: outside the field, scored against it.
            photo(80.0, 0.90, 0.90, 0.95, 5.0),
        ];
        let want = [(true, 0.541666666667), (true, 0.395833333333), (true, 0.0425), (false, 0.279166666667)];
        for (got, (passes, q)) in scores(&photos).iter().zip(want) {
            assert_eq!(got.passes, passes);
            assert!((got.q - q).abs() < 1e-9, "{} != {q}", got.q);
        }
    }

    #[test]
    fn gates_follow_the_engine() {
        let good = photo(300.0, 0.9, 0.9, 0.9, 5.0);
        let fails = [
            Measures { head_sharp: None, ..good.clone() },
            Measures { head_sharp: Some(99.0), ..good.clone() },
            Measures { confidence: 0.4, ..good.clone() },
            Measures { eye: 0.2, beak: 0.2, ..good.clone() },
            Measures { topiq: Some(3.4), ..good.clone() },
        ];
        assert!(fails.iter().all(|m| !scores(std::slice::from_ref(m))[0].passes));
        // One visible part is enough, and a missing aesthetics score is no reason to refuse.
        assert!(scores(&[Measures { eye: 0.2, topiq: None, ..good }])[0].passes);
        assert!(scores(&[]).is_empty());
    }
}

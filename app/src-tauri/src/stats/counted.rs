//! SQL shared by the statistics: which photos count, and as which species.
//!
//! A photo counts when SuperPicky saw a bird (`has_bird`), the photo is still in its
//! database (`present`) and its original exists (`file_missing = 0`), and the user
//! decided its species:
//!
//! 1. a `photo_reassign` row for the photo whose `sp_key` is still the photo's key
//!    (「改为」; it stops applying when SuperPicky relabels the photo) gives the
//!    target class, else
//! 2. an `accepted` `species_decision` on the photo's key gives SuperPicky's class.
//!
//! A `record_override` on (class, day, place) then drops the photo (`excluded`) or
//! moves it to another class (`reassigned`, one level only).

/// A photo's SuperPicky species key over alias `p`: the class id, or `unmatched:<lowercase name>`
/// when the name matched no reference species. `NULL` = unidentified.
pub const SP_KEY_SQL: &str = "CASE WHEN p.sp_class_id IS NOT NULL THEN CAST(p.sp_class_id AS TEXT) \
     WHEN trim(coalesce(p.sp_species_en,'')) <> '' THEN 'unmatched:' || lower(trim(p.sp_species_en)) END";

/// Photos that may take part in the statistics, over alias `p`.
pub const ELIGIBLE_SQL: &str = "p.has_bird = 1 AND p.present = 1 AND p.file_missing = 0";

/// Record day (`''` without a shot time) over alias `p`.
pub const DAY_SQL: &str = "coalesce(substr(p.shot_at, 1, 10), '')";

/// Record place over alias `p`: `country/region` (`/` without GPS).
pub const PLACE_SQL: &str = "coalesce(p.country, '') || '/' || coalesce(p.region, '')";

/// CTE `conf`: the counted photos with their final class, narrowed by `filter` (an
/// ` AND …` fragment over the columns `id, class_id, shot_at, country, region, rating,
/// aesthetic, head_sharp, is_flying, day, place`; may use `?1`).
pub fn counted_cte(filter: &str) -> String {
    format!(
        "conf AS (SELECT id, class_id, shot_at, country, region, rating, aesthetic, head_sharp, is_flying, day, place \
         FROM (SELECT b.id, CASE WHEN o.action = 'reassigned' THEN o.target_class_id ELSE b.class_id END AS class_id, \
                      b.shot_at, b.country, b.region, b.rating, b.aesthetic, b.head_sharp, b.is_flying, b.day, b.place \
               FROM (SELECT p.id, p.shot_at, p.country, p.region, p.rating, p.aesthetic, p.head_sharp, p.is_flying, \
                            {DAY_SQL} AS day, {PLACE_SQL} AS place, \
                            coalesce(pr.target_class_id, CASE WHEN sd.decision = 'accepted' THEN p.sp_class_id END) AS class_id \
                     FROM sp_photo p \
                     LEFT JOIN photo_reassign pr ON pr.photo_key = p.photo_key AND pr.sp_key = {SP_KEY_SQL} \
                     LEFT JOIN species_decision sd ON sd.sp_key = {SP_KEY_SQL} \
                     WHERE {ELIGIBLE_SQL}) b \
               LEFT JOIN record_override o ON o.class_id = b.class_id AND o.day = b.day AND o.place = b.place \
               WHERE b.class_id IS NOT NULL AND coalesce(o.action, '') <> 'excluded') \
         WHERE class_id IS NOT NULL{filter})"
    )
}

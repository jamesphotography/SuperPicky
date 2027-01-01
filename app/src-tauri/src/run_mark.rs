//! 每次任务一个取消记号：取消只影响取消那一刻之前开始的任务，不会带到下一次。
//! One cancel mark per job: a cancel reaches the jobs started before it and never the next one.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Clone, Default)]
pub struct RunMarks(Arc<AtomicU64>);

#[derive(Clone)]
pub struct RunMark {
    marks: RunMarks,
    id: u64,
}

impl RunMarks {
    /// 给一个新任务，已有的任务不受影响 / Marks a new job and leaves the others alone.
    pub fn join(&self) -> RunMark {
        RunMark { marks: self.clone(), id: self.0.load(Ordering::SeqCst) }
    }

    /// 给一个新任务，并作废之前的 / Marks a new job and voids the ones before it.
    pub fn replace(&self) -> RunMark {
        RunMark { marks: self.clone(), id: self.0.fetch_add(1, Ordering::SeqCst) + 1 }
    }

    pub fn cancel(&self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

impl RunMark {
    pub fn cancelled(&self) -> bool {
        self.marks.0.load(Ordering::SeqCst) != self.id
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cancel_reaches_earlier_jobs_only() {
        let marks = RunMarks::default();
        let (a, b) = (marks.join(), marks.join());
        assert!(!a.cancelled() && !b.cancelled());
        marks.cancel();
        assert!(a.cancelled() && b.cancelled());
        assert!(!marks.join().cancelled());
    }

    #[test]
    fn a_replacing_job_voids_the_one_before() {
        let marks = RunMarks::default();
        let first = marks.replace();
        let second = marks.replace();
        assert!(first.cancelled() && !second.cancelled());
        marks.cancel();
        assert!(second.cancelled());
    }
}

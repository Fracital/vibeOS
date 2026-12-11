//! Per-CPU tick counters driven by each CPU's LAPIC timer.

use crate::acpi::MAX_CPUS;
use crate::smp;
use core::sync::atomic::{AtomicU64, Ordering};

static TICKS: [AtomicU64; MAX_CPUS] = [const { AtomicU64::new(0) }; MAX_CPUS];

pub fn tick() {
    let c = smp::current_cpu();
    if c < MAX_CPUS {
        TICKS[c].fetch_add(1, Ordering::Relaxed);
    }
}

pub fn ticks(cpu: usize) -> u64 {
    TICKS[cpu].load(Ordering::Relaxed)
}

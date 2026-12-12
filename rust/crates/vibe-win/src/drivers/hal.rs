//! Hardware Abstraction Layer (`hal.dll`, `halmacpi.dll`, `halmps.dll`).
//!
//! Provides the NT IRQL state machine, spinlock acquisition/release, calibration-free
//! performance counter and invariant virtual TSC, instant zero-stall processor stall,
//! and virtual Local APIC / HPET timer registration.

use std::collections::BTreeMap;

use super::NtStatus;

/// Interrupt Request Level (`KIRQL`).
pub type Irql = u8;

pub const PASSIVE_LEVEL: Irql = 0;
pub const APC_LEVEL: Irql = 1;
pub const DISPATCH_LEVEL: Irql = 2;
pub const DIRQL_BASE: Irql = 3;
pub const CMCI_LEVEL: Irql = 5;
pub const DIRQL: Irql = 12;
pub const DIRQL_MAX: Irql = 26;
pub const PROFILE_LEVEL: Irql = 27;
pub const CLOCK_LEVEL: Irql = 28;
pub const IPI_LEVEL: Irql = 29;
pub const POWER_LEVEL: Irql = 30;
pub const HIGH_LEVEL: Irql = 31;

/// Default calibration-free QPC frequency: 10 MHz (100 ns per tick).
pub const DEFAULT_QPC_FREQUENCY_HZ: u64 = 10_000_000;

/// Default invariant virtual TSC frequency: 3.0 GHz.
pub const DEFAULT_TSC_FREQUENCY_HZ: u64 = 3_000_000_000;

/// Windows FILETIME epoch offset for 2026-01-01T00:00:00Z in 100 ns intervals since 1601-01-01.
pub const BASE_FILETIME_100NS: u64 = 134_117_280_000_000_000;

/// Returns true if `irql` is in the device interrupt range (`DIRQL_BASE..=DIRQL_MAX`).
pub const fn is_dirql(irql: Irql) -> bool {
    irql >= DIRQL_BASE && irql <= DIRQL_MAX
}

/// Which Windows HAL variant is emulated.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HalVariant {
    HalStandard,
    HalAcpi,
    HalMacpi,
    HalMps,
    HalX64,
}

impl HalVariant {
    pub const fn dll_name(self) -> &'static str {
        match self {
            Self::HalStandard => "hal.dll",
            Self::HalAcpi => "halacpi.dll",
            Self::HalMacpi => "halmacpi.dll",
            Self::HalMps => "halmps.dll",
            Self::HalX64 => "hal.dll",
        }
    }
}

/// Kernel spinlock (`KSPIN_LOCK`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SpinLock {
    pub locked: bool,
    pub owner_cpu: Option<u32>,
    pub saved_irql: Irql,
    pub acquire_count: u64,
    pub contention_count: u64,
}

impl SpinLock {
    pub const fn new() -> Self {
        Self {
            locked: false,
            owner_cpu: None,
            saved_irql: PASSIVE_LEVEL,
            acquire_count: 0,
            contention_count: 0,
        }
    }
}

/// Hardware timer source managed by the HAL.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TimerSource {
    LocalApic,
    Hpet,
    Pit8254,
    AcpiPmTimer,
    InvariantTsc,
}

/// Registered virtual hardware timer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtualTimer {
    pub id: u32,
    pub source: TimerSource,
    pub name: String,
    pub frequency_hz: u64,
    pub period_ns: u64,
    pub vector: u8,
    pub periodic: bool,
    pub enabled: bool,
    pub next_fire_ns: u64,
    pub fire_count: u64,
}

/// IRQL transition log record `(cpu_index, old_irql, new_irql)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IrqlTransition {
    pub cpu: u32,
    pub old_irql: Irql,
    pub new_irql: Irql,
}

/// Complete HAL state for all virtual processors.
#[derive(Debug, Clone)]
pub struct HalState {
    pub variant: HalVariant,
    pub cpu_count: u32,
    current_irql: Vec<Irql>,
    irql_history: Vec<IrqlTransition>,
    pub qpc_frequency_hz: u64,
    pub tsc_frequency_hz: u64,
    virtual_time_ns: u64,
    last_qpc_ticks: i64,
    pub stall_total_us: u64,
    timers: BTreeMap<u32, VirtualTimer>,
    next_timer_id: u32,
}

impl HalState {
    /// Creates a new HAL instance with calibration-free QPC/TSC and pre-registered
    /// Local APIC and HPET virtual timers.
    pub fn new(variant: HalVariant, cpu_count: u32) -> Self {
        let count = cpu_count.max(1);
        let mut hal = Self {
            variant,
            cpu_count: count,
            current_irql: vec![PASSIVE_LEVEL; count as usize],
            irql_history: Vec::new(),
            qpc_frequency_hz: DEFAULT_QPC_FREQUENCY_HZ,
            tsc_frequency_hz: DEFAULT_TSC_FREQUENCY_HZ,
            virtual_time_ns: 0,
            last_qpc_ticks: 0,
            stall_total_us: 0,
            timers: BTreeMap::new(),
            next_timer_id: 1,
        };

        // Pre-register the standard 15.625 ms Local APIC system clock and 1 ms HPET comparator.
        hal.register_timer(
            TimerSource::LocalApic,
            "LAPIC System Clock",
            15_625_000,
            0xD1,
            true,
        );
        hal.register_timer(
            TimerSource::Hpet,
            "HPET Comparator 0",
            1_000_000,
            0xD2,
            true,
        );
        hal
    }

    /// Returns the current IRQL on `cpu` (`KeGetCurrentIrql`).
    pub fn ke_get_current_irql(&self, cpu: u32) -> Irql {
        self.current_irql
            .get(cpu as usize)
            .copied()
            .unwrap_or(PASSIVE_LEVEL)
    }

    /// Raises the IRQL on `cpu` (`KeRaiseIrql`), returning the previous IRQL.
    /// Fails with `STATUS_INVALID_PARAMETER` if `new_irql > HIGH_LEVEL` or `new_irql < current`.
    pub fn ke_raise_irql(&mut self, cpu: u32, new_irql: Irql) -> Result<Irql, NtStatus> {
        if new_irql > HIGH_LEVEL {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        let slot = self
            .current_irql
            .get_mut(cpu as usize)
            .ok_or(NtStatus::STATUS_INVALID_PARAMETER)?;
        let old = *slot;
        if new_irql < old {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        *slot = new_irql;
        self.record_irql_transition(cpu, old, new_irql);
        Ok(old)
    }

    /// Lowers the IRQL on `cpu` (`KeLowerIrql`).
    /// Fails with `STATUS_INVALID_PARAMETER` if `new_irql > current`.
    pub fn ke_lower_irql(&mut self, cpu: u32, new_irql: Irql) -> Result<(), NtStatus> {
        let slot = self
            .current_irql
            .get_mut(cpu as usize)
            .ok_or(NtStatus::STATUS_INVALID_PARAMETER)?;
        let old = *slot;
        if new_irql > old {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        *slot = new_irql;
        self.record_irql_transition(cpu, old, new_irql);
        Ok(())
    }

    /// Raises `cpu` to `DISPATCH_LEVEL` and acquires `lock` (`KeAcquireSpinLock`).
    pub fn ke_acquire_spin_lock(&mut self, cpu: u32, lock: &mut SpinLock) -> Result<Irql, NtStatus> {
        let current = self.ke_get_current_irql(cpu);
        let target = current.max(DISPATCH_LEVEL);
        let old_irql = self.ke_raise_irql(cpu, target)?;
        if lock.locked {
            lock.contention_count = lock.contention_count.saturating_add(1);
            // Restore IRQL if the same CPU attempted recursive acquisition.
            if lock.owner_cpu == Some(cpu) {
                let _ = self.ke_lower_irql(cpu, old_irql);
                return Err(NtStatus::STATUS_UNSUCCESSFUL);
            }
        }
        lock.locked = true;
        lock.owner_cpu = Some(cpu);
        lock.saved_irql = old_irql;
        lock.acquire_count = lock.acquire_count.saturating_add(1);
        Ok(old_irql)
    }

    /// Releases `lock` and lowers `cpu` back to `old_irql` (`KeReleaseSpinLock`).
    pub fn ke_release_spin_lock(
        &mut self,
        cpu: u32,
        lock: &mut SpinLock,
        old_irql: Irql,
    ) -> Result<(), NtStatus> {
        if !lock.locked || lock.owner_cpu != Some(cpu) {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        lock.locked = false;
        lock.owner_cpu = None;
        self.ke_lower_irql(cpu, old_irql)
    }

    /// Acquires `lock` assuming `cpu` is already at or above `DISPATCH_LEVEL`.
    pub fn ke_acquire_spin_lock_at_dpc_level(
        &self,
        cpu: u32,
        lock: &mut SpinLock,
    ) -> Result<(), NtStatus> {
        if self.ke_get_current_irql(cpu) < DISPATCH_LEVEL {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        if lock.locked && lock.owner_cpu == Some(cpu) {
            lock.contention_count = lock.contention_count.saturating_add(1);
            return Err(NtStatus::STATUS_UNSUCCESSFUL);
        }
        lock.locked = true;
        lock.owner_cpu = Some(cpu);
        lock.acquire_count = lock.acquire_count.saturating_add(1);
        Ok(())
    }

    /// Releases `lock` without changing IRQL (`KeReleaseSpinLockFromDpcLevel`).
    pub fn ke_release_spin_lock_from_dpc_level(
        &self,
        cpu: u32,
        lock: &mut SpinLock,
    ) -> Result<(), NtStatus> {
        if !lock.locked || lock.owner_cpu != Some(cpu) {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        lock.locked = false;
        lock.owner_cpu = None;
        Ok(())
    }

    /// Calibration-free `KeQueryPerformanceFrequency` (10 MHz default).
    pub fn ke_query_performance_frequency(&self) -> i64 {
        self.qpc_frequency_hz as i64
    }

    /// Calibration-free `KeQueryPerformanceCounter`.
    /// Guaranteed strictly monotonic across consecutive calls without any PIT/TSC calibration loop.
    pub fn ke_query_performance_counter(&mut self) -> i64 {
        let computed = ((self.virtual_time_ns as u128 * self.qpc_frequency_hz as u128)
            / 1_000_000_000u128) as i64;
        let ticks = if computed <= self.last_qpc_ticks {
            self.last_qpc_ticks.saturating_add(1)
        } else {
            computed
        };
        self.last_qpc_ticks = ticks;
        ticks
    }

    /// Reads the invariant virtual TSC derived from `virtual_time_ns`.
    pub fn read_tsc(&self) -> u64 {
        ((self.virtual_time_ns as u128 * self.tsc_frequency_hz as u128) / 1_000_000_000u128)
            as u64
    }

    /// Instant zero-stall `KeStallExecutionProcessor`.
    /// Advances the virtual clock by `microseconds` immediately without busy-waiting.
    pub fn ke_stall_execution_processor(&mut self, microseconds: u32) {
        let delta_ns = u64::from(microseconds).saturating_mul(1_000);
        self.stall_total_us = self.stall_total_us.saturating_add(u64::from(microseconds));
        let _ = self.advance_time_ns(delta_ns);
    }

    /// Returns the current virtual time in nanoseconds since HAL boot.
    pub fn virtual_time_ns(&self) -> u64 {
        self.virtual_time_ns
    }

    /// Returns the current system time in 100 ns Windows FILETIME ticks.
    pub fn ke_query_system_time_100ns(&self) -> u64 {
        BASE_FILETIME_100NS.saturating_add(self.virtual_time_ns / 100)
    }

    /// Registers a virtual APIC, HPET, or auxiliary timer.
    pub fn register_timer(
        &mut self,
        source: TimerSource,
        name: impl Into<String>,
        period_ns: u64,
        vector: u8,
        periodic: bool,
    ) -> u32 {
        let id = self.next_timer_id;
        self.next_timer_id = self.next_timer_id.saturating_add(1);
        let safe_period = period_ns.max(1);
        let freq = 1_000_000_000u64.saturating_div(safe_period).max(1);
        let timer = VirtualTimer {
            id,
            source,
            name: name.into(),
            frequency_hz: freq,
            period_ns: safe_period,
            vector,
            periodic,
            enabled: true,
            next_fire_ns: self.virtual_time_ns.saturating_add(safe_period),
            fire_count: 0,
        };
        self.timers.insert(id, timer);
        id
    }

    /// Enables or disables a registered timer by ID.
    pub fn set_timer_enabled(&mut self, id: u32, enabled: bool) -> bool {
        if let Some(timer) = self.timers.get_mut(&id) {
            timer.enabled = enabled;
            if enabled {
                timer.next_fire_ns = self.virtual_time_ns.saturating_add(timer.period_ns);
            }
            true
        } else {
            false
        }
    }

    /// Looks up a registered timer by ID.
    pub fn get_timer(&self, id: u32) -> Option<&VirtualTimer> {
        self.timers.get(&id)
    }

    /// Returns all registered timers.
    pub fn timers(&self) -> impl Iterator<Item = &VirtualTimer> {
        self.timers.values()
    }

    /// Advances the virtual clock by `delta_ns` and returns `(timer_id, vector)` for every
    /// timer expiration that occurred in the interval.
    pub fn advance_time_ns(&mut self, delta_ns: u64) -> Vec<(u32, u8)> {
        self.virtual_time_ns = self.virtual_time_ns.saturating_add(delta_ns);
        let now = self.virtual_time_ns;
        let mut fired = Vec::new();
        for timer in self.timers.values_mut() {
            if !timer.enabled || now < timer.next_fire_ns {
                continue;
            }
            if timer.periodic {
                let elapsed = now - timer.next_fire_ns;
                let triggers = 1 + elapsed / timer.period_ns;
                timer.fire_count = timer.fire_count.saturating_add(triggers);
                timer.next_fire_ns = timer
                    .next_fire_ns
                    .saturating_add(triggers.saturating_mul(timer.period_ns));
                fired.push((timer.id, timer.vector));
            } else {
                timer.fire_count = timer.fire_count.saturating_add(1);
                timer.enabled = false;
                fired.push((timer.id, timer.vector));
            }
        }
        fired
    }

    /// Returns recorded IRQL transitions for diagnostics.
    pub fn irql_history(&self) -> &[IrqlTransition] {
        &self.irql_history
    }

    fn record_irql_transition(&mut self, cpu: u32, old_irql: Irql, new_irql: Irql) {
        if self.irql_history.len() >= 256 {
            self.irql_history.remove(0);
        }
        self.irql_history.push(IrqlTransition {
            cpu,
            old_irql,
            new_irql,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn irql_raise_lower_and_validation() {
        let mut hal = HalState::new(HalVariant::HalMacpi, 4);
        assert_eq!(hal.ke_get_current_irql(0), PASSIVE_LEVEL);

        let prev = hal.ke_raise_irql(0, APC_LEVEL).unwrap();
        assert_eq!(prev, PASSIVE_LEVEL);
        assert_eq!(hal.ke_get_current_irql(0), APC_LEVEL);

        let prev2 = hal.ke_raise_irql(0, CLOCK_LEVEL).unwrap();
        assert_eq!(prev2, APC_LEVEL);
        assert!(hal.ke_raise_irql(0, DISPATCH_LEVEL).is_err());
        assert!(hal.ke_lower_irql(0, HIGH_LEVEL).is_err());

        hal.ke_lower_irql(0, prev2).unwrap();
        hal.ke_lower_irql(0, prev).unwrap();
        assert_eq!(hal.ke_get_current_irql(0), PASSIVE_LEVEL);
        assert!(is_dirql(DIRQL));
        assert!(!is_dirql(DISPATCH_LEVEL));
    }

    #[test]
    fn spinlock_raises_to_dispatch_and_restores() {
        let mut hal = HalState::new(HalVariant::HalMps, 2);
        let mut lock = SpinLock::new();

        let saved = hal.ke_acquire_spin_lock(0, &mut lock).unwrap();
        assert_eq!(saved, PASSIVE_LEVEL);
        assert_eq!(hal.ke_get_current_irql(0), DISPATCH_LEVEL);
        assert!(lock.locked);
        assert_eq!(lock.acquire_count, 1);

        // Same-CPU recursive acquire fails cleanly.
        assert!(hal.ke_acquire_spin_lock(0, &mut lock).is_err());
        assert_eq!(lock.contention_count, 1);

        hal.ke_release_spin_lock(0, &mut lock, saved).unwrap();
        assert!(!lock.locked);
        assert_eq!(hal.ke_get_current_irql(0), PASSIVE_LEVEL);
    }

    #[test]
    fn qpc_tsc_and_zero_stall_advance() {
        let mut hal = HalState::new(HalVariant::HalX64, 1);
        assert_eq!(hal.ke_query_performance_frequency(), 10_000_000);

        let t1 = hal.ke_query_performance_counter();
        let t2 = hal.ke_query_performance_counter();
        assert!(t2 > t1);

        // 50 ms stall advances virtual clock instantly without blocking.
        hal.ke_stall_execution_processor(50_000);
        assert_eq!(hal.stall_total_us, 50_000);
        assert_eq!(hal.virtual_time_ns(), 50_000_000);
        let t3 = hal.ke_query_performance_counter();
        assert_eq!(t3, 500_000);
        assert_eq!(hal.read_tsc(), 150_000_000);

        // Pre-registered LAPIC (15.625 ms) and HPET (1 ms) timers fired during the 50 ms advance.
        let lapic = hal.get_timer(1).unwrap();
        let hpet = hal.get_timer(2).unwrap();
        assert_eq!(lapic.fire_count, 3);
        assert_eq!(hpet.fire_count, 50);
    }
}

//! `spoolsv.exe` - Windows Print Spooler Service.
//!
//! Manages printer queues, EMF/RAW job spooling, pause/resume/cancel job
//! controls, default printer selection, and page rendering progression.

use std::collections::BTreeMap;

/// Supported Windows print spooler data types.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrintDataType {
    Emf,
    Raw,
    Xps,
    Text,
}

impl PrintDataType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Emf => "NT EMF 1.008",
            Self::Raw => "RAW",
            Self::Xps => "XPS_PASS",
            Self::Text => "TEXT",
        }
    }
}

/// Lifecycle state of a spooled print job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrintJobState {
    Spooling,
    Queued,
    Printing,
    Paused,
    Canceled,
    Completed,
    Error,
}

/// Status of an installed printer queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrinterStatus {
    Ready,
    Printing,
    Paused,
    Offline,
}

/// Error returned by `spoolsv.exe` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpoolerError {
    PrinterAlreadyExists(String),
    PrinterNotFound(String),
    NoDefaultPrinter,
    JobNotFound(u32),
    InvalidJobState {
        job_id: u32,
        state: PrintJobState,
        action: &'static str,
    },
    PrinterOffline(String),
}

/// Single spooled document job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrintJob {
    pub job_id: u32,
    pub printer_name: String,
    pub document_name: String,
    pub owner: String,
    pub data_type: PrintDataType,
    pub payload: Vec<u8>,
    pub total_pages: u32,
    pub pages_printed: u32,
    pub priority: u8,
    pub state: PrintJobState,
}

/// Single printer queue managed by `spoolsv.exe`.
#[derive(Debug, Clone)]
pub struct PrinterQueue {
    pub name: String,
    pub port: String,
    pub driver_name: String,
    pub status: PrinterStatus,
    pub jobs: Vec<PrintJob>,
}

impl PrinterQueue {
    pub fn new(
        name: impl Into<String>,
        port: impl Into<String>,
        driver_name: impl Into<String>,
    ) -> Self {
        Self {
            name: name.into(),
            port: port.into(),
            driver_name: driver_name.into(),
            status: PrinterStatus::Ready,
            jobs: Vec::new(),
        }
    }
}

/// Print Spooler daemon (`spoolsv.exe`).
#[derive(Debug, Clone)]
pub struct SpoolsvDaemon {
    pub printers: BTreeMap<String, PrinterQueue>,
    pub default_printer: Option<String>,
    next_job_id: u32,
}

impl Default for SpoolsvDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl SpoolsvDaemon {
    pub fn new() -> Self {
        Self {
            printers: BTreeMap::new(),
            default_printer: None,
            next_job_id: 1,
        }
    }

    pub fn add_printer(
        &mut self,
        name: impl Into<String>,
        port: impl Into<String>,
        driver_name: impl Into<String>,
    ) -> Result<(), SpoolerError> {
        let name = name.into();
        if self.printers.contains_key(&name) {
            return Err(SpoolerError::PrinterAlreadyExists(name));
        }
        let queue = PrinterQueue::new(name.clone(), port, driver_name);
        self.printers.insert(name.clone(), queue);
        if self.default_printer.is_none() {
            self.default_printer = Some(name);
        }
        Ok(())
    }

    pub fn set_default_printer(&mut self, name: &str) -> Result<(), SpoolerError> {
        if !self.printers.contains_key(name) {
            return Err(SpoolerError::PrinterNotFound(name.to_string()));
        }
        self.default_printer = Some(name.to_string());
        Ok(())
    }

    pub fn submit_job(
        &mut self,
        printer_name: Option<&str>,
        document_name: impl Into<String>,
        owner: impl Into<String>,
        data_type: PrintDataType,
        payload: Vec<u8>,
        total_pages: u32,
    ) -> Result<u32, SpoolerError> {
        let target = match printer_name {
            Some(p) => p.to_string(),
            None => self
                .default_printer
                .clone()
                .ok_or(SpoolerError::NoDefaultPrinter)?,
        };
        let queue = self
            .printers
            .get_mut(&target)
            .ok_or_else(|| SpoolerError::PrinterNotFound(target.clone()))?;
        if queue.status == PrinterStatus::Offline {
            return Err(SpoolerError::PrinterOffline(target));
        }

        let job_id = self.next_job_id;
        self.next_job_id += 1;
        let pages = total_pages.max(1);
        queue.jobs.push(PrintJob {
            job_id,
            printer_name: target,
            document_name: document_name.into(),
            owner: owner.into(),
            data_type,
            payload,
            total_pages: pages,
            pages_printed: 0,
            priority: 1,
            state: PrintJobState::Queued,
        });
        Ok(job_id)
    }

    fn find_job_mut(&mut self, job_id: u32) -> Result<&mut PrintJob, SpoolerError> {
        for queue in self.printers.values_mut() {
            if let Some(job) = queue.jobs.iter_mut().find(|j| j.job_id == job_id) {
                return Ok(job);
            }
        }
        Err(SpoolerError::JobNotFound(job_id))
    }

    pub fn get_job(&self, job_id: u32) -> Option<&PrintJob> {
        self.printers
            .values()
            .find_map(|q| q.jobs.iter().find(|j| j.job_id == job_id))
    }

    pub fn pause_job(&mut self, job_id: u32) -> Result<(), SpoolerError> {
        let job = self.find_job_mut(job_id)?;
        match job.state {
            PrintJobState::Queued | PrintJobState::Printing | PrintJobState::Spooling => {
                job.state = PrintJobState::Paused;
                Ok(())
            }
            other => Err(SpoolerError::InvalidJobState {
                job_id,
                state: other,
                action: "Pause",
            }),
        }
    }

    pub fn resume_job(&mut self, job_id: u32) -> Result<(), SpoolerError> {
        let job = self.find_job_mut(job_id)?;
        match job.state {
            PrintJobState::Paused => {
                job.state = PrintJobState::Queued;
                Ok(())
            }
            other => Err(SpoolerError::InvalidJobState {
                job_id,
                state: other,
                action: "Resume",
            }),
        }
    }

    pub fn cancel_job(&mut self, job_id: u32) -> Result<(), SpoolerError> {
        let job = self.find_job_mut(job_id)?;
        match job.state {
            PrintJobState::Completed | PrintJobState::Canceled => {
                Err(SpoolerError::InvalidJobState {
                    job_id,
                    state: job.state,
                    action: "Cancel",
                })
            }
            _ => {
                job.state = PrintJobState::Canceled;
                Ok(())
            }
        }
    }

    /// Advances printing by one page on each non-paused, online printer queue.
    pub fn process_page_tick(&mut self) -> Vec<u32> {
        let mut completed = Vec::new();
        for queue in self.printers.values_mut() {
            if queue.status == PrinterStatus::Paused || queue.status == PrinterStatus::Offline {
                continue;
            }
            if let Some(job) = queue
                .jobs
                .iter_mut()
                .find(|j| matches!(j.state, PrintJobState::Queued | PrintJobState::Printing))
            {
                queue.status = PrinterStatus::Printing;
                job.state = PrintJobState::Printing;
                job.pages_printed = job.pages_printed.saturating_add(1);
                if job.pages_printed >= job.total_pages {
                    job.state = PrintJobState::Completed;
                    completed.push(job.job_id);
                    queue.status = PrinterStatus::Ready;
                }
            } else {
                queue.status = PrinterStatus::Ready;
            }
        }
        completed
    }
}

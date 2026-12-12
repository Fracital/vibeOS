//! Local Session Manager (`lsm.exe`).
//!
//! Manages the Windows Terminal Services session table (Session 0 for services,
//! Session 1+ for interactive console and RDP sessions), Fast User Switching
//! (`ConnectSession`, `DisconnectSession`, `LogoffSession`), and
//! `WTS_SESSION_CHANGE` notification broadcasting.

use std::collections::{BTreeMap, VecDeque};

use super::{ScmError, SessionState};

/// Transport/protocol binding for a terminal session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum SessionProtocol {
    Services = 0,
    Console = 1,
    Rdp = 2,
}

/// Win32 `WTS_*` event codes delivered via `WM_WTSSESSION_CHANGE` and
/// `SERVICE_CONTROL_SESSIONCHANGE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum WtsSessionChangeEvent {
    ConsoleConnect = 0x1,
    ConsoleDisconnect = 0x2,
    RemoteConnect = 0x3,
    RemoteDisconnect = 0x4,
    SessionLogon = 0x5,
    SessionLogoff = 0x6,
    SessionLock = 0x7,
    SessionUnlock = 0x8,
    SessionRemoteControl = 0x9,
    SessionCreate = 0xA,
    SessionTerminate = 0xB,
}

impl WtsSessionChangeEvent {
    pub fn as_u32(self) -> u32 {
        self as u32
    }
}

/// One broadcast `WTS_SESSION_CHANGE` notification payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WtsSessionNotification {
    pub event: WtsSessionChangeEvent,
    pub session_id: u32,
    pub tick: u64,
}

/// Subscription filter (`NOTIFY_FOR_THIS_SESSION` vs `NOTIFY_FOR_ALL_SESSIONS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionNotificationScope {
    ThisSession(u32),
    AllSessions,
}

/// A registered listener receiving `WTS_SESSION_CHANGE` broadcasts.
#[derive(Debug, Clone)]
pub struct SessionNotificationSubscriber {
    pub subscriber_id: u64,
    pub name: String,
    pub scope: SessionNotificationScope,
    pub inbox: VecDeque<WtsSessionNotification>,
}

/// One row in the Local Session Manager session table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalSession {
    pub session_id: u32,
    pub win_station_name: String,
    pub protocol: SessionProtocol,
    pub state: SessionState,
    pub user_name: Option<String>,
    pub domain_name: Option<String>,
    pub client_name: Option<String>,
    pub locked: bool,
    pub created_at_tick: u64,
    pub last_state_change_tick: u64,
}

/// `lsm.exe` Local Session Manager daemon.
#[derive(Debug, Clone)]
pub struct LocalSessionManager {
    sessions: BTreeMap<u32, TerminalSession>,
    subscribers: BTreeMap<u64, SessionNotificationSubscriber>,
    event_log: Vec<WtsSessionNotification>,
    next_session_id: u32,
    next_subscriber_id: u64,
}

impl Default for LocalSessionManager {
    fn default() -> Self {
        Self::new()
    }
}

impl LocalSessionManager {
    /// Creates an LSM initialized with Session 0 (`Services`) and the RDP
    /// listener session (`RDP-Tcp` in `Listen` state).
    pub fn new() -> Self {
        let mut sessions = BTreeMap::new();
        sessions.insert(
            0,
            TerminalSession {
                session_id: 0,
                win_station_name: "Services".into(),
                protocol: SessionProtocol::Services,
                state: SessionState::Active,
                user_name: Some("SYSTEM".into()),
                domain_name: Some("NT AUTHORITY".into()),
                client_name: None,
                locked: false,
                created_at_tick: 0,
                last_state_change_tick: 0,
            },
        );
        sessions.insert(
            65536,
            TerminalSession {
                session_id: 65536,
                win_station_name: "RDP-Tcp".into(),
                protocol: SessionProtocol::Rdp,
                state: SessionState::Listen,
                user_name: None,
                domain_name: None,
                client_name: None,
                locked: false,
                created_at_tick: 0,
                last_state_change_tick: 0,
            },
        );
        Self {
            sessions,
            subscribers: BTreeMap::new(),
            event_log: Vec::new(),
            next_session_id: 1,
            next_subscriber_id: 1,
        }
    }

    /// Creates a new interactive console or RDP session (Session 1+) in
    /// `Connected` state and broadcasts `WTS_SESSION_CREATE`.
    pub fn create_session(
        &mut self,
        protocol: SessionProtocol,
        win_station_name: Option<&str>,
        tick: u64,
    ) -> u32 {
        let session_id = self.next_session_id;
        self.next_session_id += 1;
        let station = match win_station_name {
            Some(name) => name.to_string(),
            None => match protocol {
                SessionProtocol::Console => "Console".into(),
                SessionProtocol::Rdp => format!("RDP-Tcp#{session_id}"),
                SessionProtocol::Services => format!("Services#{session_id}"),
            },
        };
        let state = match protocol {
            SessionProtocol::Services => SessionState::Active,
            SessionProtocol::Console | SessionProtocol::Rdp => SessionState::Connected,
        };
        self.sessions.insert(
            session_id,
            TerminalSession {
                session_id,
                win_station_name: station,
                protocol,
                state,
                user_name: None,
                domain_name: None,
                client_name: None,
                locked: false,
                created_at_tick: tick,
                last_state_change_tick: tick,
            },
        );
        self.broadcast(WtsSessionChangeEvent::SessionCreate, session_id, tick);
        session_id
    }

    /// Completes user logon on `session_id`, transitioning it to `Active` and
    /// broadcasting `WTS_SESSION_LOGON` plus the appropriate connect event.
    pub fn logon_session(
        &mut self,
        session_id: u32,
        domain: &str,
        user: &str,
        tick: u64,
    ) -> Result<(), ScmError> {
        if session_id == 0 {
            return Err(ScmError::InvalidSessionState {
                session_id,
                state: SessionState::Active,
            });
        }
        let protocol = {
            let sess = self
                .sessions
                .get_mut(&session_id)
                .ok_or(ScmError::SessionNotFound(session_id))?;
            if sess.state == SessionState::Down || sess.state == SessionState::Listen {
                return Err(ScmError::InvalidSessionState {
                    session_id,
                    state: sess.state,
                });
            }
            sess.domain_name = Some(domain.to_string());
            sess.user_name = Some(user.to_string());
            sess.state = SessionState::Active;
            sess.locked = false;
            sess.last_state_change_tick = tick;
            sess.protocol
        };

        // For console logons, disconnect any other active console session.
        if protocol == SessionProtocol::Console {
            let other_active: Vec<u32> = self
                .sessions
                .values()
                .filter(|s| {
                    s.session_id != session_id
                        && s.session_id != 0
                        && s.protocol == SessionProtocol::Console
                        && s.state == SessionState::Active
                })
                .map(|s| s.session_id)
                .collect();
            for other_id in other_active {
                self.disconnect_session(other_id, tick)?;
            }
        }

        let connect_evt = match protocol {
            SessionProtocol::Rdp => WtsSessionChangeEvent::RemoteConnect,
            _ => WtsSessionChangeEvent::ConsoleConnect,
        };
        self.broadcast(connect_evt, session_id, tick);
        self.broadcast(WtsSessionChangeEvent::SessionLogon, session_id, tick);
        Ok(())
    }

    /// `ConnectSession` (Fast User Switching / RDP reconnect): attaches
    /// `session_id` to `target_protocol`, disconnecting any previously active
    /// console session when attaching to the physical console.
    pub fn connect_session(
        &mut self,
        session_id: u32,
        target_protocol: SessionProtocol,
        tick: u64,
    ) -> Result<(), ScmError> {
        if session_id == 0 {
            return Err(ScmError::InvalidSessionState {
                session_id,
                state: SessionState::Active,
            });
        }
        {
            let sess = self
                .sessions
                .get(&session_id)
                .ok_or(ScmError::SessionNotFound(session_id))?;
            if sess.state == SessionState::Down || sess.state == SessionState::Listen {
                return Err(ScmError::InvalidSessionState {
                    session_id,
                    state: sess.state,
                });
            }
        }

        if target_protocol == SessionProtocol::Console {
            let displaced: Vec<u32> = self
                .sessions
                .values()
                .filter(|s| {
                    s.session_id != session_id
                        && s.session_id != 0
                        && s.protocol == SessionProtocol::Console
                        && s.state == SessionState::Active
                })
                .map(|s| s.session_id)
                .collect();
            for prev_id in displaced {
                self.disconnect_session(prev_id, tick)?;
            }
        }

        let sess = self
            .sessions
            .get_mut(&session_id)
            .ok_or(ScmError::SessionNotFound(session_id))?;
        sess.protocol = target_protocol;
        sess.win_station_name = match target_protocol {
            SessionProtocol::Console => "Console".into(),
            SessionProtocol::Rdp => format!("RDP-Tcp#{session_id}"),
            SessionProtocol::Services => "Services".into(),
        };
        sess.state = SessionState::Active;
        sess.last_state_change_tick = tick;

        let evt = match target_protocol {
            SessionProtocol::Rdp => WtsSessionChangeEvent::RemoteConnect,
            _ => WtsSessionChangeEvent::ConsoleConnect,
        };
        self.broadcast(evt, session_id, tick);
        Ok(())
    }

    /// `DisconnectSession`: detaches a user session without terminating its
    /// processes, transitioning `Active`/`Connected` -> `Disconnected`.
    pub fn disconnect_session(&mut self, session_id: u32, tick: u64) -> Result<(), ScmError> {
        if session_id == 0 {
            return Err(ScmError::InvalidSessionState {
                session_id,
                state: SessionState::Active,
            });
        }
        let protocol = {
            let sess = self
                .sessions
                .get_mut(&session_id)
                .ok_or(ScmError::SessionNotFound(session_id))?;
            if !matches!(sess.state, SessionState::Active | SessionState::Connected) {
                return Err(ScmError::InvalidSessionState {
                    session_id,
                    state: sess.state,
                });
            }
            sess.state = SessionState::Disconnected;
            sess.win_station_name = String::new();
            sess.last_state_change_tick = tick;
            sess.protocol
        };

        let evt = match protocol {
            SessionProtocol::Rdp => WtsSessionChangeEvent::RemoteDisconnect,
            _ => WtsSessionChangeEvent::ConsoleDisconnect,
        };
        self.broadcast(evt, session_id, tick);
        Ok(())
    }

    /// `LogoffSession`: logs off and terminates a user session, broadcasting
    /// `WTS_SESSION_LOGOFF` and `WTS_SESSION_TERMINATE` and removing it from
    /// the active session table.
    pub fn logoff_session(&mut self, session_id: u32, tick: u64) -> Result<(), ScmError> {
        if session_id == 0 {
            return Err(ScmError::InvalidSessionState {
                session_id,
                state: SessionState::Active,
            });
        }
        let existed = self.sessions.get_mut(&session_id);
        match existed {
            Some(sess) => {
                if sess.state == SessionState::Listen {
                    return Err(ScmError::InvalidSessionState {
                        session_id,
                        state: sess.state,
                    });
                }
                sess.state = SessionState::Down;
                sess.last_state_change_tick = tick;
            }
            None => return Err(ScmError::SessionNotFound(session_id)),
        }
        self.broadcast(WtsSessionChangeEvent::SessionLogoff, session_id, tick);
        self.broadcast(WtsSessionChangeEvent::SessionTerminate, session_id, tick);
        self.sessions.remove(&session_id);
        Ok(())
    }

    /// Locks a user session and broadcasts `WTS_SESSION_LOCK`.
    pub fn lock_session(&mut self, session_id: u32, tick: u64) -> Result<(), ScmError> {
        let sess = self
            .sessions
            .get_mut(&session_id)
            .ok_or(ScmError::SessionNotFound(session_id))?;
        sess.locked = true;
        sess.last_state_change_tick = tick;
        self.broadcast(WtsSessionChangeEvent::SessionLock, session_id, tick);
        Ok(())
    }

    /// Unlocks a user session and broadcasts `WTS_SESSION_UNLOCK`.
    pub fn unlock_session(&mut self, session_id: u32, tick: u64) -> Result<(), ScmError> {
        let sess = self
            .sessions
            .get_mut(&session_id)
            .ok_or(ScmError::SessionNotFound(session_id))?;
        sess.locked = false;
        sess.last_state_change_tick = tick;
        self.broadcast(WtsSessionChangeEvent::SessionUnlock, session_id, tick);
        Ok(())
    }

    /// Logs off all interactive/remote user sessions (Session 1+ excluding the
    /// RDP listener), used during system shutdown.
    pub fn logoff_all_user_sessions(&mut self, tick: u64) -> Vec<u32> {
        let user_sessions: Vec<u32> = self
            .sessions
            .values()
            .filter(|s| s.session_id != 0 && s.state != SessionState::Listen)
            .map(|s| s.session_id)
            .collect();
        let mut logged_off = Vec::new();
        for sid in user_sessions {
            if self.logoff_session(sid, tick).is_ok() {
                logged_off.push(sid);
            }
        }
        logged_off
    }

    /// `WTSRegisterSessionNotification`
    pub fn register_notification(&mut self, name: &str, scope: SessionNotificationScope) -> u64 {
        let id = self.next_subscriber_id;
        self.next_subscriber_id += 1;
        self.subscribers.insert(
            id,
            SessionNotificationSubscriber {
                subscriber_id: id,
                name: name.to_string(),
                scope,
                inbox: VecDeque::new(),
            },
        );
        id
    }

    /// `WTSUnRegisterSessionNotification`
    pub fn unregister_notification(&mut self, subscriber_id: u64) -> bool {
        self.subscribers.remove(&subscriber_id).is_some()
    }

    /// Drains all pending `WTS_SESSION_CHANGE` notifications for a subscriber.
    pub fn drain_notifications(&mut self, subscriber_id: u64) -> Vec<WtsSessionNotification> {
        self.subscribers
            .get_mut(&subscriber_id)
            .map(|sub| sub.inbox.drain(..).collect())
            .unwrap_or_default()
    }

    /// `WTSGetActiveConsoleSessionId`
    pub fn active_console_session_id(&self) -> Option<u32> {
        self.sessions
            .values()
            .find(|s| {
                s.session_id != 0
                    && s.protocol == SessionProtocol::Console
                    && s.state == SessionState::Active
            })
            .map(|s| s.session_id)
    }

    /// `WTSEnumerateSessions`
    pub fn enumerate_sessions(&self) -> Vec<&TerminalSession> {
        self.sessions.values().collect()
    }

    pub fn get_session(&self, session_id: u32) -> Option<&TerminalSession> {
        self.sessions.get(&session_id)
    }

    pub fn event_log(&self) -> &[WtsSessionNotification] {
        &self.event_log
    }

    fn broadcast(&mut self, event: WtsSessionChangeEvent, session_id: u32, tick: u64) {
        let note = WtsSessionNotification {
            event,
            session_id,
            tick,
        };
        self.event_log.push(note.clone());
        for sub in self.subscribers.values_mut() {
            let matches = match sub.scope {
                SessionNotificationScope::AllSessions => true,
                SessionNotificationScope::ThisSession(target) => target == session_id,
            };
            if matches {
                sub.inbox.push_back(note.clone());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session0_is_protected_and_rdp_disconnect_reconnect_works() {
        let mut lsm = LocalSessionManager::new();
        assert!(lsm.disconnect_session(0, 1).is_err());
        assert!(lsm.logoff_session(0, 2).is_err());

        let rdp_sid = lsm.create_session(SessionProtocol::Rdp, None, 10);
        let scoped_sub =
            lsm.register_notification("RdpAgent", SessionNotificationScope::ThisSession(rdp_sid));

        lsm.logon_session(rdp_sid, "CORP", "alice", 20).unwrap();
        lsm.lock_session(rdp_sid, 30).unwrap();
        lsm.unlock_session(rdp_sid, 40).unwrap();
        lsm.disconnect_session(rdp_sid, 50).unwrap();
        assert_eq!(
            lsm.get_session(rdp_sid).unwrap().state,
            SessionState::Disconnected
        );
        lsm.connect_session(rdp_sid, SessionProtocol::Rdp, 60)
            .unwrap();
        assert_eq!(lsm.get_session(rdp_sid).unwrap().state, SessionState::Active);

        let events: Vec<WtsSessionChangeEvent> = lsm
            .drain_notifications(scoped_sub)
            .into_iter()
            .map(|n| n.event)
            .collect();
        assert_eq!(
            events,
            vec![
                WtsSessionChangeEvent::RemoteConnect,
                WtsSessionChangeEvent::SessionLogon,
                WtsSessionChangeEvent::SessionLock,
                WtsSessionChangeEvent::SessionUnlock,
                WtsSessionChangeEvent::RemoteDisconnect,
                WtsSessionChangeEvent::RemoteConnect,
            ]
        );
        assert!(lsm.unregister_notification(scoped_sub));
    }
}

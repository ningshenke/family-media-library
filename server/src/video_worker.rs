//! Only packaged media helpers are eligible. Never search PATH or the caller's directory.
use crate::db::{Error, Result};
use axum::http::StatusCode;
use std::path::PathBuf;
use tokio::process::Command;

#[derive(Clone, Copy)]
pub(crate) enum Worker {
    Captions,
    Remux,
}

impl Worker {
    fn path(self) -> Option<PathBuf> {
        let name = match self {
            Self::Captions => "reader-video-captions",
            Self::Remux => "reader-video-remux",
        };
        #[cfg(windows)]
        {
            let exe = std::env::current_exe().ok()?;
            let dir = exe.parent()?;
            for library in [
                "avformat-59",
                "avcodec-59",
                "avutil-57",
                "swresample-4",
                "swscale-6",
            ] {
                if !dir.join(format!("{library}.dll")).is_file() {
                    return None;
                }
            }
            Some(dir.join(format!("{name}.exe")))
        }
        #[cfg(not(windows))]
        {
            cfg!(target_os = "linux").then(|| PathBuf::from("/usr/local/bin").join(name))
        }
    }

    pub(crate) fn available(self) -> bool {
        self.path().is_some_and(|p| p.is_file())
    }

    pub(crate) fn command(self) -> Result<Command> {
        let path = self.path().filter(|p| p.is_file()).ok_or_else(|| {
            Error(
                StatusCode::SERVICE_UNAVAILABLE,
                "影音组件不完整，请修复家庭库安装或更新服务。".into(),
            )
        })?;
        let mut command = Command::new(&path);
        command.env_clear();
        #[cfg(windows)]
        {
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
            command.current_dir(path.parent().unwrap());
            if let Some(root) = std::env::var_os("SystemRoot") {
                command.env("SystemRoot", root);
            }
        }
        Ok(command)
    }
}

// Original ASS layout and text burn-in depend on the Linux libass worker and fonts.
pub(crate) const STYLED: bool = cfg!(target_os = "linux");

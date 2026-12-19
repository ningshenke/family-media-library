use std::{
    env,
    error::Error,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    time::Duration,
};

#[cfg(windows)]
mod desktop_stop;

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    if args.first().is_some_and(|v| {
        matches!(
            v.as_str(),
            "verify-backup" | "restore-backup" | "webdav-upload" | "webdav-restore"
        )
    }) {
        return reader_rs_server::backup::cli(&args)
            .await
            .map_err(|e| e.1.into());
    }
    let port: u16 = env::var("PORT").unwrap_or_else(|_| "5890".into()).parse()?;
    if port == 0 {
        return Err("PORT must be between 1 and 65535".into());
    }
    if env::args().nth(1).as_deref() == Some("healthcheck") {
        return healthcheck(port);
    }
    let store = reader_rs_server::db::Store::configured().map_err(|e| e.1)?;
    if args.as_slice() == ["scan-books-offline"] {
        let stats = reader_rs_server::scan_offline(store)
            .await
            .map_err(|e| e.1)?;
        println!("{stats}");
        if stats["failed"].as_u64() != Some(0) {
            return Err("Some books could not be indexed".into());
        }
        return Ok(());
    }
    if env::args().nth(1).as_deref() == Some("setup-code") {
        println!(
            "{}",
            reader_rs_server::setup_code(&store)
                .await
                .map_err(|e| e.1)?
        );
        return Ok(());
    }
    let host = env::var("HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let address: SocketAddr = format!("{host}:{port}").parse()?;
    let listener = tokio::net::TcpListener::bind(address).await?;
    println!(
        "Reader RS {} listening on http://{address}",
        env!("CARGO_PKG_VERSION")
    );
    let jobs = store.background_jobs.clone();
    #[cfg(windows)]
    let desktop = desktop_stop::register()?;
    let app = reader_rs_server::router(store);
    let stop = tokio_util::sync::CancellationToken::new();
    let extra = if let Ok(ip) = env::var("FAMILY_DESKTOP_LAN") {
        let ip: std::net::Ipv4Addr = ip.parse()?;
        if !address.ip().is_loopback() || !ip.is_private() {
            return Err("Desktop LAN binding requires a private LAN address and a loopback primary listener".into());
        }
        let lan = tokio::net::TcpListener::bind((ip, port)).await?;
        let lan_app = app.clone();
        let done = stop.clone().cancelled_owned();
        Some(tokio::spawn(async move {
            axum::serve(lan, lan_app).with_graceful_shutdown(done).await
        }))
    } else {
        None
    };
    let signal = stop.clone();
    #[cfg(windows)]
    let monitor = desktop.clone();
    tokio::spawn(async move {
        #[cfg(windows)]
        tokio::select! { _ = shutdown() => {}, _ = desktop_stop::wait(monitor) => {} }
        #[cfg(not(windows))]
        shutdown().await;
        signal.cancel();
    });
    axum::serve(listener, app)
        .with_graceful_shutdown(stop.cancelled_owned())
        .await?;
    if let Some(extra) = extra {
        extra.await??;
    }
    // Both listeners have drained. No handler can now enqueue a new
    // backup or scan after we check for outstanding work.
    jobs.close();
    jobs.wait().await;
    Ok(())
}

async fn shutdown() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("install Ctrl-C handler")
    };
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                .expect("install SIGTERM handler");
        tokio::select! { _ = ctrl_c => {}, _ = terminate.recv() => {} }
    }
    #[cfg(not(unix))]
    ctrl_c.await;
}

fn healthcheck(port: u16) -> Result<(), Box<dyn Error>> {
    let timeout = Duration::from_secs(3);
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&address, timeout)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    stream.write_all(
        b"GET /api/v1/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
    )?;
    let mut prefix = [0_u8; b"HTTP/1.1 200 ".len()];
    stream.read_exact(&mut prefix)?;
    if &prefix != b"HTTP/1.1 200 " {
        return Err("health endpoint did not return HTTP 200".into());
    }
    Ok(())
}

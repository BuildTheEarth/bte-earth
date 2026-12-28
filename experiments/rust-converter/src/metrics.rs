//! Numbers for Prometheus, served on a port of their own: Metrics.java, without those about Java's memory.
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

const NAMES: [(&str, &str); 4] = [
    ("bteearth_conversion_failures_total", "Steps that failed"),
    ("bteearth_conversion_seconds_total", "Time that those steps took"),
    ("bteearth_conversion_steps_total", "Steps of the converter, of up to 256 changed tiles each"),
    ("bteearth_converted_tiles_total", "Changed full-detail tiles that were converted"),
];

#[derive(Clone, Default)]
pub struct Metrics(Arc<Mutex<[f64; 4]>>);

impl Metrics {
    pub fn failed(&self) {
        self.0.lock().unwrap()[0] += 1.0;
    }

    pub fn converted(&self, tiles: usize, seconds: f64) {
        let mut n = self.0.lock().unwrap();
        n[1] += seconds;
        n[2] += 1.0;
        n[3] += tiles as f64;
    }

    fn text(&self) -> String {
        let values = *self.0.lock().unwrap();
        NAMES.iter().zip(values).map(|((n, help), v)| format!("# HELP {n} {help}\n# TYPE {n} counter\n{n} {v}\n")).collect()
    }

    /// Serves /metrics when METRICS_PORT is set. HOST is the address to listen on.
    pub fn serve(&self) -> std::io::Result<()> {
        let port = std::env::var("METRICS_PORT").unwrap_or_default();
        if port.trim().is_empty() {
            return Ok(());
        }
        let address = format!("{}:{port}", std::env::var("HOST").unwrap_or("127.0.0.1".into()));
        let listener = TcpListener::bind(&address)?;
        println!("Metrics on {address}");
        let metrics = self.clone();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
                let mut lines = BufReader::new(&stream).lines();
                let first = lines.next().and_then(Result::ok).unwrap_or_default();
                while lines.next().and_then(Result::ok).is_some_and(|l| !l.is_empty()) {}
                let path = first.split(' ').nth(1).unwrap_or("").split('?').next().unwrap_or("");
                let (status, body) = if path == "/metrics" { ("200 OK", metrics.text()) } else { ("404 Not Found", String::new()) };
                let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: text/plain; version=0.0.4; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        Ok(())
    }
}

#![cfg(windows)]

use serde_json::Value;
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

struct OwnedChild(Child);
impl Drop for OwnedChild {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn node_exe() -> String {
    let output = Command::new("node")
        .args(["-p", "process.execPath"])
        .output()
        .unwrap();
    assert!(output.status.success());
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

fn vane_process(args: &[String]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_vane-mcp"))
        .arg("process")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .unwrap()
}

fn parse_rows(output: &std::process::Output) -> Vec<Value> {
    assert!(
        output.status.success(),
        "expected success, status={:?}, stdout={:?}, stderr={:?}",
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        output.stderr.is_empty(),
        "unexpected stderr: {:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

fn read_first_json_line(child: &mut Child) -> Value {
    let stdout = child.stdout.take().unwrap();
    let mut line = String::new();
    let read = BufReader::new(stdout).read_line(&mut line).unwrap();
    assert!(read > 0, "child exited before writing JSON line");
    serde_json::from_str(&line).unwrap()
}

fn wait_absent(pid: u32) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        let out = vane_process(&["ids".into(), pid.to_string()]);
        if parse_rows(&out).is_empty() {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("pid {pid} remained present in ids output");
}

#[test]
fn process_tree_discovers_three_levels_with_matching_ids() {
    let node = node_exe();
    let script = r#"
const { spawn } = require('node:child_process');
const childScript = `
  const { spawn } = require('node:child_process');
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { windowsHide: true, stdio: 'ignore' });
  grandchild.on('spawn', () => process.stdout.write(JSON.stringify({ grandchild: grandchild.pid }) + String.fromCharCode(10)));
  setInterval(() => {}, 1000);
`;
const child = spawn(process.execPath, ['-e', childScript], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
let buf = '';
child.stdout.setEncoding('utf8').on('data', chunk => {
  buf += chunk;
  const end = buf.indexOf('\n');
  if (end >= 0) {
    const { grandchild } = JSON.parse(buf.slice(0, end));
    process.stdout.write(JSON.stringify({ root: process.pid, child: child.pid, grandchild }) + '\n');
  }
});
setInterval(() => {}, 1000);
"#;
    let mut root = OwnedChild(
        Command::new(&node)
            .args(["-e", script])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let pids = read_first_json_line(&mut root.0);
    let root_pid = pids["root"].as_u64().unwrap() as u32;
    let child_pid = pids["child"].as_u64().unwrap() as u32;
    let grandchild_pid = pids["grandchild"].as_u64().unwrap() as u32;

    let tree_rows = parse_rows(&vane_process(&["tree".into(), root_pid.to_string()]));
    let tree_pids: Vec<u32> = tree_rows
        .iter()
        .map(|row| row["ProcessId"].as_u64().unwrap() as u32)
        .collect();
    assert!(tree_pids.contains(&root_pid), "{tree_rows:?}");
    assert!(tree_pids.contains(&child_pid), "{tree_rows:?}");
    assert!(tree_pids.contains(&grandchild_pid), "{tree_rows:?}");

    let id_rows = parse_rows(&vane_process(&[
        "ids".into(),
        root_pid.to_string(),
        child_pid.to_string(),
        grandchild_pid.to_string(),
    ]));
    for target in [root_pid, child_pid, grandchild_pid] {
        let tree_row = tree_rows
            .iter()
            .find(|r| r["ProcessId"].as_u64().unwrap() as u32 == target)
            .unwrap();
        let id_row = id_rows
            .iter()
            .find(|r| r["ProcessId"].as_u64().unwrap() as u32 == target)
            .unwrap();
        let ticks = tree_row["CreationTicks"].as_str().unwrap();
        assert!(ticks.parse::<u64>().unwrap() > 0, "{tree_row:?}");
        assert_eq!(id_row["CreationTicks"].as_str().unwrap(), ticks);
    }

    let specs: Vec<String> = std::iter::once("terminate".to_owned())
        .chain(tree_rows.iter().map(|row| {
            format!(
                "{}:{}",
                row["ProcessId"].as_u64().unwrap(),
                row["CreationTicks"].as_str().unwrap()
            )
        }))
        .collect();
    let terminated = vane_process(&specs);
    assert!(terminated.status.success());
    assert!(terminated.stdout.is_empty());
    assert!(terminated.stderr.is_empty());
    for target in [root_pid, child_pid, grandchild_pid] {
        wait_absent(target);
    }
}

#[test]
fn process_ids_omits_terminated_zombie_with_open_handle() {
    let node = node_exe();
    let mut child = OwnedChild(
        Command::new(&node)
            .args(["-e", "setInterval(()=>{},1000)"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let pid = child.0.id();
    let live_rows = parse_rows(&vane_process(&["ids".into(), pid.to_string()]));
    assert_eq!(live_rows.len(), 1);
    assert_eq!(live_rows[0]["ProcessId"].as_u64().unwrap() as u32, pid);

    child.0.kill().unwrap();
    // Deliberately do NOT call child.0.wait() yet so the process handle remains open (zombie).
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let rows = parse_rows(&vane_process(&["ids".into(), pid.to_string()]));
        if rows.is_empty() {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "terminated zombie PID {pid} still reported alive: {rows:?}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    let _ = child.0.wait();
}

#[test]
fn process_terminate_checks_birth_stops_late_descendant_and_ignores_exited() {
    let node = node_exe();
    let dir = std::env::current_dir()
        .unwrap()
        .join("../../target/issue-27/process-tests")
        .join(format!(
            "{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
    std::fs::create_dir_all(&dir).unwrap();
    let trigger = dir.join("spawn");
    let receipt = dir.join("late.json");
    let script = r#"
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const [trigger, receipt] = process.argv.slice(1);
const timer = setInterval(() => {
  if (!fs.existsSync(trigger)) return;
  clearInterval(timer);
  const late = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  late.on('spawn', () => fs.writeFileSync(receipt, JSON.stringify({ pid: late.pid })));
}, 10);
process.stdout.write(JSON.stringify({ pid: process.pid }) + '\n');
setInterval(() => {}, 1000);
"#;
    let mut parent = OwnedChild(
        Command::new(&node)
            .args([
                "-e",
                script,
                trigger.to_str().unwrap(),
                receipt.to_str().unwrap(),
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let parent_pid = read_first_json_line(&mut parent.0)["pid"].as_u64().unwrap() as u32;
    let initial = parse_rows(&vane_process(&["ids".into(), parent_pid.to_string()]));
    assert_eq!(initial.len(), 1);
    let parent_birth = initial[0]["CreationTicks"].as_str().unwrap().to_owned();

    // Wrong birth must leave the live process untouched.
    let wrong = vane_process(&["terminate".into(), format!("{parent_pid}:100")]);
    assert!(wrong.status.success());
    assert!(parent.0.try_wait().unwrap().is_none());
    assert_eq!(
        parse_rows(&vane_process(&["ids".into(), parent_pid.to_string()])).len(),
        1
    );

    // Spawn a late detached descendant not included in the initial cohort spec.
    std::fs::write(&trigger, b"go").unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !receipt.exists() {
        assert!(
            Instant::now() < deadline,
            "late descendant barrier timed out"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    let late_pid =
        serde_json::from_slice::<Value>(&std::fs::read(&receipt).unwrap()).unwrap()["pid"]
            .as_u64()
            .unwrap() as u32;
    assert_eq!(
        parse_rows(&vane_process(&["ids".into(), late_pid.to_string()])).len(),
        1
    );

    let killed = vane_process(&["terminate".into(), format!("{parent_pid}:{parent_birth}")]);
    assert!(killed.status.success());
    assert!(killed.stdout.is_empty());
    assert!(killed.stderr.is_empty());
    wait_absent(parent_pid);
    wait_absent(late_pid);

    // Retrying an already-exited PID exits 0 cleanly.
    let retry = vane_process(&["terminate".into(), format!("{parent_pid}:{parent_birth}")]);
    assert!(retry.status.success());
    assert!(retry.stdout.is_empty());
    assert!(retry.stderr.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn process_rejects_invalid_arguments_without_output_leakage() {
    for args in [
        vec![],
        vec!["invalid-query".into()],
        vec!["tree".into(), "0".into()],
        vec!["terminate".into(), "123:0".into()],
    ] {
        let out = vane_process(&args);
        assert!(!out.status.success(), "expected failure for {args:?}");
        assert!(out.stdout.is_empty(), "unexpected stdout for {args:?}");
        assert!(out.stderr.is_empty(), "unexpected stderr for {args:?}");
    }
}

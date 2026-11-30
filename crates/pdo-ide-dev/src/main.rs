//! `pdo` of pdo-ide's development daemon: the core's whole binary (CLI, exit
//! codes, daemon) with the « IDE lite » extension registered, nothing else.
//! For the Feature Paths of the IDE lite (`make dev-daemon`, see
//! docs/agents/run-scenario.md); never distributed.

use std::process::ExitCode;

use pdo_extension_api::Extension;

fn main() -> ExitCode {
    pdo::main_with(|| vec![Box::new(pdo_ext_ide::Ide::new()) as Box<dyn Extension>])
}

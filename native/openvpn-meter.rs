//! Integer accounting and funded restore policy for the OV connector.
#![no_std]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { core::arch::wasm32::unreachable() }
const MAX: u64 = (1u64 << 53) - 1;
/// A reset on a different control plane is not proof of a refund.
/// The caller retains the old reading on a negative result and reports drift.
#[no_mangle]
pub extern "C" fn snapshot(last: u64, observed: u64, sum: u64) -> i64 {
    if observed < last || observed > MAX || sum > MAX - observed { return -1; }
    (sum + observed) as i64
}
/// -1 = disable, 0 = no remote mutation, 1 = restore.
#[no_mangle]
pub extern "C" fn transition(enabled: u32, paused_by_pool: u32, blocked: u32,
                           manual: u32, eligible: u32, fresh: u32) -> i32 {
    if enabled != 0 && (blocked != 0 || manual != 0 || eligible == 0) { return -1; }
    if enabled == 0 && paused_by_pool != 0 && blocked == 0 && manual == 0
        && eligible != 0 && fresh != 0 { return 1; }
    0
}

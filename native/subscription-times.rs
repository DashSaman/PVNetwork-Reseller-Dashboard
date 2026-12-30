//! Request-local reduction of display timestamps. No imports, strings, secrets,
//! I/O or accounting data. Build with scripts/build-subscription-times.mjs.
#![no_std]

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

// The host creates a new instance for every invocation and never aliases its
// memory across requests. The first three sections are local membership,
// maximum timestamp (-1 when missing), and first-seen order. The remainder is
// the current inbound's packed client indices and (index, timestamp) pairs.
#[no_mangle]
pub static mut BUFFER: [f64; 65536] = [0.0; 65536];

#[no_mangle]
pub fn collect(n: usize, split: usize, end: usize, mut count: usize, now: f64) -> usize {
    // SAFETY: single-threaded Wasm with no imported callbacks, shared memory
    // or re-entry. JS only accesses BUFFER between calls to collect.
    let data = unsafe { &mut *core::ptr::addr_of_mut!(BUFFER) };
    assert!(n <= 8192 && count <= n && 3 * n <= split && split <= end && end <= data.len());
    data[..n].fill(0.0);
    for i in 3 * n..split {
        let key = data[i];
        let index = key.abs() as usize;
        assert!(index > 0 && index <= n);
        // Any conflicting profile disqualifies inferred ownership for this
        // inbound, including a conflict followed by another matching entry.
        if key < 0.0 {
            data[index - 1] = -1.0;
        } else if data[index - 1] == 0.0 {
            data[index - 1] = 1.0;
        }
    }

    for i in (split..end).step_by(2) {
        let key = data[i];
        let index = key.abs() as usize;
        assert!(index > 0 && index <= n && i + 1 < end);
        // Negative counter indices have an explicit, host-verified subId.
        if key > 0.0 && data[index - 1] != 1.0 {
            continue;
        }
        let raw = data[i + 1];
        // Same seconds/milliseconds and clock skew rules as onlineTimestamp.
        let ms = if raw > 0.0 && raw < 1e12 { raw * 1000.0 } else { raw };
        if !(ms >= 0.0 && ms <= now + 300000.0 && ms <= 9007199254740991.0 && ms == (ms as u64) as f64) {
            continue;
        }
        let slot = n + index - 1;
        if data[slot] < 0.0 {
            assert!(count < n);
            data[2 * n + count] = (index - 1) as f64;
            count += 1;
        }
        if ms > data[slot] {
            data[slot] = ms + 0.0;
        }
    }
    count
}

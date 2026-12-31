//! In a file of its own: the environment is the whole process's.
#![cfg(target_os = "linux")]

use eyepiece_av::hw::ask_for_low_latency;
use std::env;

#[test]
fn amds_driver_is_asked_for_low_latency_unless_the_user_set_its_variable() {
    for (users, then) in [(None, "lowlatencyenc"), (Some(""), ""), (Some("nodcc"), "nodcc")] {
        match users {
            Some(value) => env::set_var("AMD_DEBUG", value),
            None => env::remove_var("AMD_DEBUG"),
        }
        unsafe { ask_for_low_latency() };
        assert_eq!(env::var("AMD_DEBUG").unwrap(), then);
    }
}

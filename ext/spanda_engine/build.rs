fn main() {
    println!("cargo:rerun-if-changed=src/spanda_core.c");
    cc::Build::new()
        .file("src/spanda_core.c")
        .opt_level(3)
        .compile("spanda_core");
}
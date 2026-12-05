use std::{env, fs, path::PathBuf};

fn main() {
    let path = "../../config/devnet.json";
    println!("cargo:rerun-if-changed={path}");
    println!("cargo:rerun-if-env-changed=GREENTICK_PROGRAM_ID");
    let config: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    let address = |name: &str| config[name].as_str().unwrap();
    let resolver =
        env::var("GREENTICK_PROGRAM_ID").unwrap_or_else(|_| address("localResolver").into());
    assert!(
        resolver.len() <= 44 && resolver.chars().all(|c| c.is_ascii_alphanumeric()),
        "invalid resolver address"
    );
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("deployment.rs"),
        format!(
            "declare_id!(\"{resolver}\");\n\
             #[constant]\npub const PM_AMM: Pubkey = pubkey!(\"{}\");\n\
             #[constant]\npub const COLLATERAL_MINT: Pubkey = pubkey!(\"{}\");\n\
             const METADATA_PROGRAM: Pubkey = pubkey!(\"{}\");\n",
            address("predict"),
            address("collateral"),
            address("metadata"),
        ),
    )
    .unwrap();
}

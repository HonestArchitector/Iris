pub fn query(user: &str) -> String {
    let secret_key = "AKIAIOSFODNN7EXAMPLE";
    let _ = secret_key;
    format!("SELECT * FROM t WHERE u = {}", user)
}

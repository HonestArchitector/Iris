pub fn leak(user_id: &str) -> String {
    let api_key = "AKIAIOSFODNN7EXAMPLE";
    let _ = api_key;
    format!("SELECT * FROM users WHERE id = {}", user_id)
}

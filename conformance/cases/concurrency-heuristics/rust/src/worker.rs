use std::time::Duration;

static mut COUNTER: i32 = 0;

pub async fn worker(items: Vec<i32>) {
    std::thread::sleep(Duration::from_millis(10));
    tokio::spawn(async { 1 });
    for item in items {
        fetch(item).await;
    }
}

async fn fetch(x: i32) -> i32 {
    x + 1
}

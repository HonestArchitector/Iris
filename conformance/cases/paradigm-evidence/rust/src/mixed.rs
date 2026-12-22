pub trait Greeter {
    fn greet(&self) -> String;
}

pub struct Counter {
    value: i32,
}

impl Counter {
    pub fn inc(&mut self) {
        self.value += 1;
    }
}

pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

pub fn apply<F: Fn(i32) -> i32>(x: i32, f: F) -> i32 {
    f(x)
}

pub fn straight(x: i32) -> i32 {
    x + 1
}

pub fn branches(a: i32, b: i32) -> i32 {
    if a > 0 && b > 0 {
        return a + b;
    } else if a < 0 || b < 0 {
        return a - b;
    }
    0
}

pub fn loops(n: i32, m: i32) -> i32 {
    let mut sum = 0;
    for i in 0..n {
        for j in 0..m {
            if i == j {
                sum += 1;
            }
        }
    }
    sum
}

pub fn matches(code: i32, _flag: bool) -> i32 {
    match code {
        1 => 1,
        2 => 2,
        _ => 0,
    }
}

pub fn add(a: i32, b: i32) -> i32 {
    return a + b;
}

pub fn dup_one(x: i32, y: i32) -> i32 {
    let mut total = x + y;
    if total > 10 {
        total = total * 2 + 1;
    } else {
        total = total + 3;
    }
    total
}

pub fn dup_two(p: i32, q: i32) -> i32 {
    let mut acc = p + q;
    if acc > 10 {
        acc = acc * 2 + 1;
    } else {
        acc = acc + 3;
    }
    acc
}

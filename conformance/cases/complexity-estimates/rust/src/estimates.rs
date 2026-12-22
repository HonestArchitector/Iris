pub fn quadratic(n: i32) -> i32 {
    let mut s = 0;
    for i in 0..n {
        for j in 0..n {
            s += i + j;
        }
    }
    s
}

pub fn halving(mut n: i32) -> i32 {
    let mut c = 0;
    while n > 1 {
        n /= 2;
        c += 1;
    }
    c
}

pub fn linear_log(data: &mut Vec<i32>) {
    data.sort();
}

pub fn factorial(n: i32) -> i32 {
    if n <= 1 {
        return 1;
    }
    n * factorial(n - 1)
}

pub fn search(n: i32) -> i32 {
    if n <= 1 {
        return n;
    }
    search(n / 2)
}

pub fn cubic_via_callee(n: i32) -> i32 {
    let mut s = 0;
    for _ in 0..n {
        s += quadratic(n);
    }
    s
}

pub fn grid(n: i32) -> Vec<i32> {
    let mut out = Vec::new();
    for i in 0..n {
        for j in 0..n {
            out.push(i + j);
        }
    }
    out
}

pub fn new_in_nested(n: i32) -> usize {
    let mut c = 0;
    for _ in 0..n {
        for _ in 0..n {
            let b = Box::new(1);
            c += *b;
        }
    }
    c
}

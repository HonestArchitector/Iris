// iris-disable-next-line ALG001 -- intentionally bounded
pub fn suppressed_quad(n: i32) -> i32 {
    let mut s = 0;
    for i in 0..n {
        for j in 0..n {
            s += i + j;
        }
    }
    s
}

pub fn reported_quad(n: i32) -> i32 {
    let mut s = 0;
    for i in 0..n {
        for j in 0..n {
            s += i + j;
        }
    }
    s
}

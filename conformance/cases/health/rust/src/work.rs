pub fn quad(n: i32) -> i32 {
    let mut sum = 0;
    for i in 0..n {
        for j in 0..n {
            sum += i + j;
        }
    }
    sum
}

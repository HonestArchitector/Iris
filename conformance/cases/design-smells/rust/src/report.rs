pub struct Customer {
    pub a: i32,
    pub b: i32,
    pub c: i32,
}

pub struct Printer {
    p: i32,
    q: i32,
    r: i32,
}

impl Printer {
    pub fn envy(&self, c: &Customer) -> i32 {
        c.a + c.b + c.c
    }

    pub fn balanced(&self, c: &Customer) -> i32 {
        self.p + self.q + self.r + c.a + c.b + c.c
    }

    pub fn few(&self, c: &Customer) -> i32 {
        c.a + c.b
    }
}

pub struct God {
    f1: i32,
    f2: i32,
}

impl God {
    pub fn part1(&self, c: &Customer, x: i32) -> i32 {
        if x > 1 && x < 10 && x != 5 {
            return self.f1 + c.a + c.b;
        }
        0
    }

    pub fn part2(&self, c: &Customer, y: i32) -> i32 {
        if y > 1 && y < 10 && y != 5 {
            return self.f2 + c.c;
        }
        0
    }
}

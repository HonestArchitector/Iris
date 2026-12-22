pub struct Other {
    pub a: i32,
    pub b: i32,
}

pub struct Mixed {
    x: i32,
    y: i32,
    z: i32,
}

impl Mixed {
    pub fn m1(&self) -> i32 {
        self.x
    }

    pub fn m2(&self) -> i32 {
        self.x + 1
    }

    pub fn m3(&self, o: &Other) -> i32 {
        self.y + o.a
    }

    pub fn m4(&self, o: &Other) -> i32 {
        self.z + o.b
    }
}

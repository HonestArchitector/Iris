pub struct Leaf { pub v: i32 }
pub struct R1 { pub next: Option<Box<R2>>, pub leaf: Leaf }
pub struct R2 { pub next: Option<Box<R3>> }
pub struct R3 { pub next: Option<Box<R1>> }
pub struct Tail { pub r: R1 }

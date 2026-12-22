pub struct N1 { pub next: Option<Box<N2>> }
pub struct N2 { pub next: Option<Box<N3>> }
pub struct N3 { pub next: Option<Box<N1>> }
pub struct P1 { pub other: Option<Box<P2>> }
pub struct P2 { pub other: Option<Box<P1>> }
pub struct Leaf { pub v: i32 }

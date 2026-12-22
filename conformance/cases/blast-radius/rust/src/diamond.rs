pub struct Bottom { pub v: i32 }
pub struct Left { pub b: Bottom }
pub struct Right { pub b: Bottom }
pub struct Top { pub l: Left, pub r: Right }

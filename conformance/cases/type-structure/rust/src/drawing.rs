pub trait Drawable {
    fn draw(&self, scale: f64) -> String;
}

pub enum Color {
    Red,
    Green,
    Blue,
}

pub struct Shape {
    pub color: Color,
    name: String,
}

pub struct Canvas<T> {
    pub items: Vec<Shape>,
    pub active: Option<Shape>,
    pub tag: T,
}

impl Shape {
    pub const MAX_SIZE: i32 = 100;

    pub fn new(color: Color, name: String) -> Shape {
        Shape { color, name }
    }

    pub fn label(&self) -> String {
        self.name.clone()
    }
}

impl Drawable for Shape {
    fn draw(&self, scale: f64) -> String {
        format!("{}:{}", self.name, scale)
    }
}

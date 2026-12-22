use crate::domain::{Entity, Repo};

pub struct OrderService {
    pub repo: Box<dyn Repo>,
    pub item: Entity,
}

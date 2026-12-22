use crate::domain::{Entity, Repo};

pub struct SqlRepo {
    pub last: Entity,
}

impl Repo for SqlRepo {}

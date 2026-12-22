use crate::infra::SqlRepo;
use crate::services::OrderService;

pub struct Program {
    pub repo: SqlRepo,
    pub svc: OrderService,
}

use crate::domain::Order;
use crate::services::Service;

pub struct Controller {
    pub svc: Service,
    pub bad: Order,
}

export function reported(a: number[]): number { let n = 0; for (const x of a) { for (const y of a) { n += x * y; } } return n; }

// iris-disable-next-line ALG001
export function next(a: number[]): number { let n = 0; for (const x of a) { for (const y of a) { n += x * y; } } return n; }

export function same(a: number[]): number { let n = 0; for (const x of a) { for (const y of a) { n += x * y; } } return n; } // iris-disable-line ALG001

// iris-disable-next-line CC001
export function otherRule(a: number[]): number { let n = 0; for (const x of a) { for (const y of a) { n += x * y; } } return n; }

export function reasoned(a: number[]): number { let n = 0; for (const x of a) { for (const y of a) { n += x * y; } } return n; } // iris-disable-line alg001, CC003 -- input is bounded

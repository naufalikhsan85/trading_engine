# CLAUDE.md

## Engineering Rules

Version: 1.0

Status: Mandatory

---

# PRIMARY OBJECTIVE

Build a reliable trading system.

Not a clever system.

Not a complex system.

Reliability > Features.

---

# GENERAL RULES

## Rule 1

Always prefer simple solutions.

---

## Rule 2

Avoid premature optimization.

---

## Rule 3

Avoid unnecessary abstractions.

---

## Rule 4

Avoid adding new dependencies unless necessary.

---

# TYPESCRIPT RULES

Strict mode required.

Never use:

```typescript
any
```

Prefer:

```typescript
unknown
```

or

explicit types.

---

Always define:

Interfaces

DTOs

Enums

---

# DATABASE RULES

Use repositories.

Never query database from controller.

Never use raw SQL in controller.

---

# CONTROLLER RULES

Controllers must:

* validate request
* call service
* return response

Nothing else.

---

# SERVICE RULES

Business logic belongs in services.

---

# REPOSITORY RULES

Repositories only perform persistence operations.

No business logic.

---

# LOGGING RULES

Every critical action must be logged.

Examples:

Order Created

Order Filled

Position Opened

Position Closed

Risk Triggered

Circuit Breaker Triggered

---

# TRADING RULES

Trading logic must follow:

TRADING_RULES.md

If conflict exists:

TRADING_RULES.md wins.

---

# SAFETY RULES

Risk Manager approval required before execution.

Execution Engine must never bypass Risk Manager.

---

# ERROR RULES

Never swallow errors.

Always:

* log
* classify
* propagate

---

# TESTING RULES

Every service requires tests.

Priority:

Risk

Execution

Reconciliation

Position

Portfolio

---

# PERFORMANCE RULES

Do not optimize before measuring.

---

# DATABASE SAFETY

Never delete trading history.

Use:

status

or

soft delete.

---

# RECOVERY RULES

Application restart must:

* load settings
* load open positions
* run reconciliation
* resume safely

---

# TELEGRAM RULES

Critical events must notify.

Examples:

Exchange Offline

Circuit Breaker

Reconciliation Failed

Daily Stop Loss

---

# UI RULES

Keep UI simple.

Bootstrap only.

No SPA.

No React.

No NextJS.

No unnecessary JavaScript.

---

# DEPLOYMENT RULES

Docker only.

No Docker Compose.

No Kubernetes.

Single application container.

Single PostgreSQL container.

---

# PROJECT GOAL

The project is successful when:

* stable
* understandable
* maintainable
* profitable

Complexity is not a goal.

Reliability is the goal.

```
```

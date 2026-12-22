# Social accounts

Each line shows a connection. The foreign keys below name the exact columns.

### Brand term

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Brand term"]
```

### Social account

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Social account"]
  n0["Marketing posts (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Social sign in"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Social sign in

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Social sign in"]
  n0["Social account"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

## Foreign keys

| From table and columns                                      | To table and columns                         |
| ----------------------------------------------------------- | -------------------------------------------- |
| post (`social_account_id`, `platform`)                      | social_account (`id`, `platform`)            |
| social_account (`changed_by_user_id`)                       | app_user (`id`)                              |
| social_account (`changed_for_user_id`)                      | app_user (`id`)                              |
| social_account (`owner_party_id`, `x_owned_by_partner`)     | app_user (`id`, `is_account_partner`)        |
| social_account (`changed_by_job`)                           | job (`slug`)                                 |
| social_account (`owner_party_id`)                           | party (`id`)                                 |
| social_sign_in (`signed_in_by_user_id`)                     | app_user (`id`)                              |
| social_sign_in (`social_account_id`, `platform_account_id`) | social_account (`id`, `platform_account_id`) |

## Connects to

Numbers count foreign keys between the two areas.

[Marketing posts](viewpoint-marketing-posts.md) (1) · [People](viewpoint-people.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (5)

## Tables

- brand_term
- social_account
- social_sign_in

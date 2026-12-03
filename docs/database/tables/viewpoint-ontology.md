# Ontology

Each line shows a connection. The foreign keys below name the exact columns.

### Ontology attribute

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology attribute"]
  n0["Ontology item"]
  center --- n0
  n1["Ontology revision"]
  center --- n1
```

### Ontology concept

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology concept"]
  n0["Ontology revision"]
  center --- n0
  n1["Ontology storage"]
  center --- n1
```

### Ontology item

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology item"]
  n0["Ontology attribute"]
  center --- n0
  n1["Ontology metric"]
  center --- n1
  n2["Ontology relationship"]
  center --- n2
  n3["Ontology revision"]
  center --- n3
  n4["Ontology synonym"]
  center --- n4
```

### Ontology metric

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology metric"]
  n0["Ontology item"]
  center --- n0
  n1["Ontology revision"]
  center --- n1
```

### Ontology relationship

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology relationship"]
  n0["Ontology item"]
  center --- n0
  n1["Ontology revision"]
  center --- n1
```

### Ontology release

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology release"]
  n0["Ontology release revision"]
  center --- n0
```

### Ontology release revision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology release revision"]
  n0["Doc (area)"]
  center --- n0
  n1["Ontology release"]
  center --- n1
  n2["Ontology revision"]
  center --- n2
```

### Ontology revision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology revision"]
  n0["Ontology attribute"]
  center --- n0
  n1["Ontology concept"]
  center --- n1
  n2["Ontology item"]
  center --- n2
  n3["Ontology metric"]
  center --- n3
  n4["Ontology relationship"]
  center --- n4
  n5["Ontology release revision"]
  center --- n5
  n6["Ontology rule"]
  center --- n6
  n7["Ontology source"]
  center --- n7
```

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology revision"]
  n0["Ontology synonym"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Ontology rule

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology rule"]
  n0["Ontology revision"]
  center --- n0
```

### Ontology source

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology source"]
  n0["Ontology revision"]
  center --- n0
```

### Ontology storage

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology storage"]
  n0["Ontology concept"]
  center --- n0
```

### Ontology synonym

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ontology synonym"]
  n0["Ontology item"]
  center --- n0
  n1["Ontology revision"]
  center --- n1
```

## Foreign keys

| From table and columns                                                                                       | To table and columns                                                                                     |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| [doc_ontology_revision](next.doc_ontology_revision.md) (`release_key`, `kind`, `key`, `version`)             | [ontology_release_revision](next.ontology_release_revision.md) (`release_key`, `kind`, `key`, `version`) |
| [ontology_attribute](next.ontology_attribute.md) (`owner_kind`, `owner_key`)                                 | [ontology_item](next.ontology_item.md) (`kind`, `key`)                                                   |
| [ontology_attribute](next.ontology_attribute.md) (`kind`, `key`, `version`)                                  | [ontology_revision](next.ontology_revision.md) (`kind`, `key`, `version`)                                |
| [ontology_concept](next.ontology_concept.md) (`kind`, `key`, `version`)                                      | [ontology_revision](next.ontology_revision.md) (`kind`, `key`, `version`)                                |
| [ontology_metric](next.ontology_metric.md) (`grain_kind`, `grain_key`)                                       | [ontology_item](next.ontology_item.md) (`kind`, `key`)                                                   |
| [ontology_metric](next.ontology_metric.md) (`kind`, `key`, `version`)                                        | [ontology_revision](next.ontology_revision.md) (`kind`, `key`, `version`)                                |
| [ontology_relationship](next.ontology_relationship.md) (`rule_kind`, `rule_key`)                             | [ontology_item](next.ontology_item.md) (`kind`, `key`)                                                   |
| [ontology_relationship](next.ontology_relationship.md) (`source_kind`, `source_key`)                         | [ontology_item](next.ontology_item.md) (`kind`, `key`)                                                   |
| [ontology_relationship](next.ontology_relationship.md) (`source_kind`, `target_key`)                         | [ontology_item](next.ontology_item.md) (`kind`, `key`)                                                   |
| [ontology_relationship](next.ontology_relationship.md) (`kind`, `key`, `version`)                            | [ontology_revision](next.ontology_revision.md) (`kind`, `key`, `version`)                                |
| [ontology_release_revision](next.ontology_release_revision.md) (`release_key`)                               | [ontology_release](next.ontology_release.md) (`key`)                                                     |
| [ontology_release_revision](next.ontology_release_revision.md) (`kind`, `key`, `version`, `revision_status`) | [ontology_revision](next.ontology_revision.md) (`kind`, `key`, `version`, `status`)                      |
| [ontology_revision](next.ontology_revision.md) (`changed_by_user_id`)                                        | [app_user](next.app_user.md) (`id`)                                                                      |
| [ontology_revision](next.ontology_revision.md) (`changed_for_user_id`)                                       | [app_user](next.app_user.md) (`id`)                                                                      |
| [ontology_revision](next.ontology_revision.md) (`decided_by_user_id`, `account_partner`)                     | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                |
| [ontology_revision](next.ontology_revision.md) (`changed_by_job`)                                            | [job](next.job.md) (`slug`)                                                                              |
| [ontology_revision](next.ontology_revision.md) (`decided_by_job`)                                            | [job](next.job.md) (`slug`)                                                                              |
| [ontology_revision](next.ontology_revision.md) (`kind`, `key`)                                               | [ontology_item](next.ontology_item.md) (`kind`, `key`)                                                   |
| [ontology_rule](next.ontology_rule.md) (`kind`, `key`, `version`)                                            | [ontology_revision](next.ontology_revision.md) (`kind`, `key`, `version`)                                |
| [ontology_source](next.ontology_source.md) (`kind`, `key`, `version`)                                        | [ontology_revision](next.ontology_revision.md) (`kind`, `key`, `version`)                                |
| [ontology_storage](next.ontology_storage.md) (`key`, `version`)                                              | [ontology_concept](next.ontology_concept.md) (`key`, `version`)                                          |
| [ontology_synonym](next.ontology_synonym.md) (`owner_kind`, `owner_key`)                                     | [ontology_item](next.ontology_item.md) (`kind`, `key`)                                                   |
| [ontology_synonym](next.ontology_synonym.md) (`kind`, `key`, `version`)                                      | [ontology_revision](next.ontology_revision.md) (`kind`, `key`, `version`)                                |

## Connects to

Numbers count foreign keys between the two areas.

[Doc](viewpoint-doc.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (5)

## Tables

- [Ontology attribute](next.ontology_attribute.md)
- [Ontology concept](next.ontology_concept.md)
- [Ontology item](next.ontology_item.md)
- [Ontology metric](next.ontology_metric.md)
- [Ontology relationship](next.ontology_relationship.md)
- [Ontology release](next.ontology_release.md)
- [Ontology release revision](next.ontology_release_revision.md)
- [Ontology revision](next.ontology_revision.md)
- [Ontology rule](next.ontology_rule.md)
- [Ontology source](next.ontology_source.md)
- [Ontology storage](next.ontology_storage.md)
- [Ontology synonym](next.ontology_synonym.md)

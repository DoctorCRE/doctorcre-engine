import type { PlaybookResource } from "../../../shared/deal-playbook.ts";

export function PlaybookResourceItem({ resource }: { resource: PlaybookResource }) {
  const href = resource.template_key
    ? `/api/engine/knowledge/workflow-playbook/templates/${encodeURIComponent(resource.template_key)}`
    : resource.href && URL.parse(resource.href)?.protocol === "https:"
      ? resource.href
      : null;
  const link = href && <a href={href}>{resource.template_key ? "Download template" : "Open resource"}</a>;
  return (
    <li>
      {resource.guidance ? (
        <details>
          <summary>{resource.title}</summary>
          <p>{resource.guidance}</p>
          {link}
        </details>
      ) : href ? (
        <a href={href}>{resource.title}</a>
      ) : (
        resource.title
      )}
    </li>
  );
}

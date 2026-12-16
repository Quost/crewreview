import { useEffect, useState } from "react";
import { TrashIcon, PencilIcon } from "./icons";

interface Project { id: string; name: string; owner: string }

export function Projects() {
  const [items, setItems] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/projects")
      .then((r) => r.json())
      .then((data) => {
        setItems(data);
        setLoading(false);
      });
  }, []);

  const remove = async (id: string) => {
    await fetch(`/api/projects/${id}`, { method: "DELETE" });
    setItems((xs) => xs.filter((x) => x.id !== id));
  };

  if (loading) return <div className="spinner" />;

  return (
    <div className="page">
      <h1>Projects</h1>
      <div style={{ display: "flex", width: 1280 }}>
        {items.map((p) => (
          <div key={p.id} className="card" style={{ width: 420, flexShrink: 0 }}>
            <span style={{ whiteSpace: "nowrap" }}>{p.name}</span>
            <span style={{ color: "#bbb" }}>{p.owner}</span>
            <div onClick={() => alert("edit " + p.id)}>
              <PencilIcon />
            </div>
            <button onClick={() => remove(p.id)}>
              <TrashIcon />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

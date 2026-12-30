import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "./controls.tsx";

/** One picture as large as the window allows. Without an address, only the status shows. */
export function ImageDialog({ name, address, status, onClose, children }: { name: string; address: string | undefined; status: string; onClose: () => void; children?: ReactNode }) {
  return createPortal(
    <Dialog label="Image preview" className="file-picture" onClose={onClose}>
      <div>
        <strong>{name}</strong>
        {status && <span role="status">{status}</span>}
        {children}
      </div>
      {address === undefined ? <div className="missing" /> : <img src={address} alt={name} draggable={false} />}
    </Dialog>,
    document.body,
  );
}

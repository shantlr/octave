import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../style.css";
import { ReviewApp } from "./review-app.tsx";
import "./review.css";

const parameters = new URLSearchParams(location.search);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ReviewApp discussionId={parameters.get("discussion") ?? ""} commentId={parameters.get("comment") ?? undefined} />
  </StrictMode>,
);

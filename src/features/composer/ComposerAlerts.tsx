import type { ReactNode } from "react";
import { ColabComposerBanner } from "../colab-gpu/ColabComposer";

/** The composer's errors and any Colab G4 status banner above the prompt. */
export function ComposerAlerts({
  errors,
  colabModel,
}: {
  errors: ReactNode[];
  colabModel?: string;
}) {
  return (
    <>
      {errors.filter(Boolean).map((error, i) => (
        <p key={i} role="alert" className="composer-image-error">
          {error}
        </p>
      ))}
      <ColabComposerBanner modelId={colabModel} />
    </>
  );
}

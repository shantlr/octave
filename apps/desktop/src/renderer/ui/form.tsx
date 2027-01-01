import { createContext, type ComponentProps, type FormEvent } from "react";
import { useWork } from "./work.ts";

/** True while the form around a button waits for what it has submitted. */
export const FormWork = createContext(false);

interface Props extends Omit<ComponentProps<"form">, "onSubmit"> {
  /** Return the promise of what it starts. Until that ends, the submit button is off and shows the light, and the form submits nothing. */
  onSubmit: (event: FormEvent<HTMLFormElement>) => unknown;
}

/** A form that stays on the page. */
export function Form({ onSubmit, ...props }: Props) {
  const { isRunning, start } = useWork();
  return (
    <FormWork value={isRunning}>
      <form {...props} onSubmit={(event) => {
        event.preventDefault();
        start(() => onSubmit(event));
      }} />
    </FormWork>
  );
}

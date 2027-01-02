import { repositoryCopies } from "../support/repository-copies.ts";
import { createFixture, initializeRepository } from "./fixture.ts";

const copy = repositoryCopies(initializeRepository);
export const freshFixture = (parent?: string) => createFixture(parent, copy);

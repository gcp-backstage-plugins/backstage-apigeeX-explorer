/**
 * Where the page of the plugin is in this application, from its route reference; `undefined` when it is mounted
 * nowhere. Each frontend system gives it in its own way (`plugin.ts`), the page from its own address.
 */
import { createContext } from 'react';

export const PagePath = createContext<string | undefined>(undefined);

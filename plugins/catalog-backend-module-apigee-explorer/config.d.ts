export interface Config {
  apigeeExplorer?: {
    /**
     * The optional EntityProvider: a System per Space of spaces.json and a Resource per proxy of it. Leave it off when
     * your catalog already has an entity per proxy.
     */
    catalogProvider?: {
      /** @default false */
      enabled?: boolean;
      /** @default 30 */
      frequencyMinutes?: number;
      /**
       * Emit the proxies in no Space too.
       * @default false
       */
      emitUnassigned?: boolean;
      /** Their owner, an entity reference; required with `emitUnassigned`. */
      defaultOwner?: string;
    };
  };
}

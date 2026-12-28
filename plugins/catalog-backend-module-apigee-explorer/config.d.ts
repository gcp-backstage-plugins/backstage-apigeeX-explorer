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
      /**
       * The share of its entities one reading may remove, in percent; 100 removes any, the last one included.
       * @default 20
       */
      maxRemovalPercent?: number;
      /** Their owner, an entity reference; required with `emitUnassigned`. */
      defaultOwner?: string;
    };
  };
}

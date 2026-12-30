export interface Config {
  apigeeExplorer?: {
    /**
     * Action-link URL templates by name (see the backend's schema). The browser builds the links, so these, and no
     * other setting of the plugin, are sent to it.
     * @deepVisibility frontend
     */
    links?: {
      [name: string]: string;
    };
  };
}

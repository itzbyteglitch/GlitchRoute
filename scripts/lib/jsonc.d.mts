export interface BindingNames {
  d1: { binding: string; id: string; name: string }[];
  kv: { binding: string; id: string }[];
  durableObjects: { binding: string; className: string }[];
  ai: string[];
  assets: string[];
  services: { binding: string; service: string }[];
  vars: string[];
}

export declare function parseJsonc(text: string): Record<string, any>;
export declare function describeBindings(config: Record<string, any>): BindingNames;

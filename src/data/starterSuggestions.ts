/**
 * Ideas offered while a company is being set up. They are SUGGESTIONS ONLY: clicking one fills in a field the person can change, and nothing
 * is ever created for a company that did not ask for it. Every company names its own departments and services, whatever its business.
 */
export interface StarterSuggestions { departments: string[]; services: string[] }

export const STARTER_SUGGESTIONS: Record<string, StarterSuggestions> = {
  services: { departments: ['Delivery', 'Client services', 'Sales', 'Finance'], services: ['Consulting', 'Project delivery', 'Support and maintenance'] },
  construction_management: { departments: ['Estimating', 'Project management', 'Site operations', 'Engineering'], services: ['Pre-construction estimating', 'Quantity takeoff', 'Project management', 'Construction management'] },
  agriculture: { departments: ['Farm operations', 'Processing', 'Sales', 'Finance'], services: ['Crop production', 'Equipment hire', 'Agronomy advice'] },
  logistics: { departments: ['Dispatch', 'Warehouse', 'Fleet', 'Customer service'], services: ['Freight forwarding', 'Warehousing', 'Last-mile delivery'] },
  manufacturing: { departments: ['Production', 'Quality', 'Procurement', 'Maintenance'], services: ['Contract manufacturing', 'Prototyping', 'Repair and maintenance'] },
  other: { departments: ['Operations', 'Sales', 'Finance', 'People'], services: [] },
}

export const suggestionsFor = (industryType: string): StarterSuggestions => STARTER_SUGGESTIONS[industryType] ?? STARTER_SUGGESTIONS.other

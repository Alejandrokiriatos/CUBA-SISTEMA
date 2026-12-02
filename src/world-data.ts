export type Locality = { id: string; name: string; kind: "capital" | "city" | "town" | "island"; airport?: boolean };
export type Province = { id: string; name: string; region: "occidente" | "centro" | "oriente"; localities: Locality[] };

// Catálogo inicial de navegación. Los destinos son datos ampliables, no pantallas codificadas.
export const PROVINCES: Province[] = [
  { id: "pinar-del-rio", name: "Pinar del Río", region: "occidente", localities: [
    { id: "pinar-del-rio-ciudad", name: "Pinar del Río", kind: "capital", airport: true }, { id: "vinales", name: "Viñales", kind: "town" }, { id: "los-palacios", name: "Los Palacios", kind: "town" }, { id: "san-juan-martinez", name: "San Juan y Martínez", kind: "town" }] },
  { id: "artemisa", name: "Artemisa", region: "occidente", localities: [
    { id: "artemisa-ciudad", name: "Artemisa", kind: "capital" }, { id: "bauta", name: "Bauta", kind: "town" }, { id: "guanajay", name: "Guanajay", kind: "town" }, { id: "san-antonio-los-banos", name: "San Antonio de los Baños", kind: "town" }] },
  { id: "la-habana", name: "La Habana", region: "occidente", localities: [
    { id: "centro-habana", name: "Centro Habana", kind: "capital", airport: true }, { id: "vedado", name: "Vedado", kind: "city" }, { id: "habana-vieja", name: "La Habana Vieja", kind: "city" }, { id: "playa", name: "Playa", kind: "city" }, { id: "guanabacoa", name: "Guanabacoa", kind: "town" }] },
  { id: "mayabeque", name: "Mayabeque", region: "occidente", localities: [
    { id: "san-jose-lajas", name: "San José de las Lajas", kind: "capital" }, { id: "guines", name: "Güines", kind: "town" }, { id: "melena-sur", name: "Melena del Sur", kind: "town" }, { id: "santa-cruz-norte", name: "Santa Cruz del Norte", kind: "town" }] },
  { id: "matanzas", name: "Matanzas", region: "occidente", localities: [
    { id: "matanzas-ciudad", name: "Matanzas", kind: "capital", airport: true }, { id: "cardenas", name: "Cárdenas", kind: "city" }, { id: "varadero", name: "Varadero", kind: "city" }, { id: "colon", name: "Colón", kind: "town" }, { id: "jaguey-grande", name: "Jagüey Grande", kind: "town" }] },
  { id: " cienfuegos".trim(), name: "Cienfuegos", region: "centro", localities: [
    { id: "cienfuegos-ciudad", name: "Cienfuegos", kind: "capital", airport: true }, { id: "agua-clara", name: "Aguada de Pasajeros", kind: "town" }, { id: "cruces", name: "Cruces", kind: "town" }, { id: "palmira", name: "Palmira", kind: "town" }] },
  { id: "villa-clara", name: "Villa Clara", region: "centro", localities: [
    { id: "santa-clara", name: "Santa Clara", kind: "capital", airport: true }, { id: "sagua-la-grande", name: "Sagua la Grande", kind: "city" }, { id: "caibarien", name: "Caibarién", kind: "town" }, { id: "remedios", name: "Remedios", kind: "town" }] },
  { id: "sancti-spiritus", name: "Sancti Spíritus", region: "centro", localities: [
    { id: "sancti-spiritus-ciudad", name: "Sancti Spíritus", kind: "capital" }, { id: "trinidad", name: "Trinidad", kind: "city" }, { id: "santa-clara-del-sur", name: "Jatibonico", kind: "town" }, { id: "cabaiguan", name: "Cabaiguán", kind: "town" }] },
  { id: "ciego-de-avila", name: "Ciego de Ávila", region: "centro", localities: [
    { id: "ciego-avila-ciudad", name: "Ciego de Ávila", kind: "capital", airport: true }, { id: "moron", name: "Morón", kind: "city" }, { id: "chambas", name: "Chambas", kind: "town" }, { id: "venezuela", name: "Venezuela", kind: "town" }] },
  { id: "camaguey", name: "Camagüey", region: "centro", localities: [
    { id: "camaguey-ciudad", name: "Camagüey", kind: "capital", airport: true }, { id: "nuevitas", name: "Nuevitas", kind: "city" }, { id: "florida", name: "Florida", kind: "town" }, { id: "santa-cruz-sur", name: "Santa Cruz del Sur", kind: "town" }] },
  { id: "las-tunas", name: "Las Tunas", region: "oriente", localities: [
    { id: "las-tunas-ciudad", name: "Las Tunas", kind: "capital" }, { id: "puerto-padre", name: "Puerto Padre", kind: "town" }, { id: "jobabo", name: "Jobabo", kind: "town" }, { id: "manati", name: "Manatí", kind: "town" }] },
  { id: "holguin", name: "Holguín", region: "oriente", localities: [
    { id: "holguin-ciudad", name: "Holguín", kind: "capital", airport: true }, { id: "gibara", name: "Gibara", kind: "city" }, { id: "banes", name: "Banes", kind: "town" }, { id: "mayari", name: "Mayarí", kind: "town" }, { id: "moa", name: "Moa", kind: "city" }] },
  { id: "granma", name: "Granma", region: "oriente", localities: [
    { id: "bayamo", name: "Bayamo", kind: "capital" }, { id: "manzanillo", name: "Manzanillo", kind: "city" }, { id: "media-luna", name: "Media Luna", kind: "town" }, { id: "bartolome-maso", name: "Bartolomé Masó", kind: "town" }] },
  { id: "santiago-de-cuba", name: "Santiago de Cuba", region: "oriente", localities: [
    { id: "santiago-ciudad", name: "Santiago de Cuba", kind: "capital", airport: true }, { id: "palma-soriano", name: "Palma Soriano", kind: "city" }, { id: "contramaestre", name: "Contramaestre", kind: "town" }, { id: "el-cobre", name: "El Cobre", kind: "town" }] },
  { id: "guantanamo", name: "Guantánamo", region: "oriente", localities: [
    { id: "guantanamo-ciudad", name: "Guantánamo", kind: "capital" }, { id: "baracoa", name: "Baracoa", kind: "city", airport: true }, { id: "yateras", name: "Yateras", kind: "town" }, { id: "maisí", name: "Maisí", kind: "town" }] },
  { id: "isla-de-la-juventud", name: "Isla de la Juventud", region: "occidente", localities: [
    { id: "nueva-gerona", name: "Nueva Gerona", kind: "island", airport: true }, { id: "santa-fe-isla", name: "Santa Fe", kind: "town" }, { id: "la-demajagua", name: "La Demajagua", kind: "town" }, { id: "sierra-caballos", name: "Sierra de Caballos", kind: "town" }] }
];

export function findLocality(provinceId: string, localityId: string) {
  const province = PROVINCES.find(item => item.id === provinceId);
  const locality = province?.localities.find(item => item.id === localityId);
  return province && locality ? { province, locality } : null;
}

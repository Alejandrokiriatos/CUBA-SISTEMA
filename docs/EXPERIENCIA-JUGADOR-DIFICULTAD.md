# Experiencia del jugador y equilibrio de dificultad

## Objetivo

Cuba Drak está dirigido a un público joven. Debe sentirse como un mundo vivo, con decisiones que importan, pero no como un simulador administrativo que obligue a estudiar manuales o vigilar decenas de indicadores.

**Regla principal:** la simulación puede ser profunda por dentro; jugarla debe ser sencillo por fuera.

## Reglas de diseño obligatorias

1. **Una decisión principal por pantalla.** Mostrar primero la acción que el jugador puede realizar ahora. Los detalles avanzados quedan plegados.
2. **Consecuencias claras.** Si falta electricidad, agua, señal, combustible o stock, explicar en una frase qué está afectado y qué puede hacer el jugador.
3. **No exigir microgestión.** Los sistemas públicos trabajan automáticamente dentro de sus recursos. El jugador interviene cuando quiere ayudar, trabajar, reparar, comerciar o mejorar algo.
4. **Dificultad gradual.** Introducir primero la acción básica; desbloquear gestión avanzada después de que el jugador conozca el sistema.
5. **Errores recuperables.** Evitar pérdidas permanentes por una decisión pequeña. Antes de una compra, viaje o acción costosa, mostrar coste y consecuencia.
6. **Tiempo razonable.** No obligar a esperar largos periodos reales para tareas rutinarias. Las esperas deben tener progreso visible y alternativas útiles.
7. **Interfaz legible en móvil.** Textos cortos, botones grandes, iconos reconocibles y pocas cifras simultáneas.
8. **Sin falsas complejidades.** No añadir hambre, sed, desgaste, impuestos, facturas o menús solo para aumentar dificultad. Cada sistema debe aportar una experiencia concreta.
9. **Multijugador cooperativo.** Los jugadores deben poder ayudar a resolver problemas; nunca debe depender todo de que haya un jugador conectado con un oficio específico.
10. **Automatización con límites comprensibles.** Los NPC mantienen los servicios básicos, pero las averías graves, escasez o falta de recursos pueden reducir la capacidad y abrir oportunidades para los jugadores.

## Escala de dificultad

- **Normal (predeterminada):** economía y servicios funcionan con tolerancia; los NPC cubren guardias básicas; las tareas comunes son rápidas.
- **Desafío:** más incidencias y recursos algo más ajustados, sin convertir el juego en una obligación diaria.
- **Eventos especiales:** apagones, roturas o escasez temporales con objetivos cooperativos y recompensas. No deben ser permanentes ni bloquear el progreso.

La dificultad no debe subir por añadir más números. Debe subir por decisiones interesantes, coordinación entre jugadores y consecuencias visibles.

## Presentación de sistemas complejos

Cada sistema debe exponer solo tres niveles:

- **Jugador:** estado simple, impacto y botón de acción.
- **Trabajador/propietario:** tareas, turno, pago y recursos necesarios.
- **Administración:** configuración avanzada, historial y controles.

Por ejemplo, una avería de agua se presenta al ciudadano como «Poca agua en tu barrio · reparación en curso». El trabajador ve «Reparar tubería · requiere turno y materiales». La administración puede consultar presión, depósito, válvulas y consumo.

## Criterios de aceptación antes de añadir una función

- ¿Se entiende qué ocurre en menos de diez segundos?
- ¿El jugador sabe qué puede hacer a continuación?
- ¿La función crea una consecuencia visible en el mundo?
- ¿Puede seguir jugando aunque no haya otros jugadores conectados?
- ¿Se puede explicar en una frase sin términos técnicos?
- ¿Aporta diversión o decisiones, en lugar de trabajo repetitivo?

Si una función no cumple estos criterios, se simplifica antes de integrarla.

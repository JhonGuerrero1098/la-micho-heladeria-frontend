// Arranque: la sesión (sesion.js) se restaura también tras recargar con F5. Solo si no existe o
// venció se envía al login (replace evita volver con "Atrás").
const usuarioActual = Sesion.obtener();
if (!usuarioActual) {
    window.location.replace('login.html');
}

// Solo Administrador (1) y Superusuario (3) crean/editan/eliminan productos (precios y stock).
// El Cajero (2) consulta el inventario en modo lectura. La API aplica la misma regla (403).
const puedeEditarInventario = !!usuarioActual && (usuarioActual.idRol === 1 || usuarioActual.idRol === 3);

// Toda petición a la API:
// - va sin caché del navegador (tras guardar, los listados deben traer el estado actual);
// - lleva "Authorization: Bearer <token>" (la API rechaza con 401 las peticiones sin token);
// - si la API responde 401 (token vencido o inválido) se cierra la sesión y se vuelve al login.
const API_BASE = 'https://la-micho-heladeria-backend.onrender.com';
const fetchOriginal = window.fetch.bind(window);
window.fetch = async (recurso, opciones = {}) => {
    const url = typeof recurso === 'string' ? recurso : recurso.url;
    if (!url.startsWith(API_BASE)) {
        return fetchOriginal(recurso, { cache: 'no-store', ...opciones });
    }

    const cabeceras = new Headers(opciones.headers || {});
    const token = Sesion.token();
    if (token) cabeceras.set('Authorization', `Bearer ${token}`);

    const res = await fetchOriginal(recurso, { cache: 'no-store', ...opciones, headers: cabeceras });

    // El login (desbloqueo por inactividad) responde 401 ante contraseña incorrecta: eso no cierra la sesión
    if (res.status === 401 && !url.includes('/api/Usuarios/Login')) {
        Sesion.cerrar();
        alert('Tu sesión expiró o no es válida. Inicia sesión de nuevo.');
        window.location.replace('login.html');
    }
    return res;
};

// Escapa texto antes de insertarlo con innerHTML / plantillas. Nombres de productos, clientes,
// categorías, etc. los escribe cualquier usuario: sin escapar, un nombre como
// <img src=x onerror=...> ejecutaría código en el navegador de quien vea la tabla (XSS).
function escaparHTML(valor) {
    return String(valor ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Formato único de moneda (POS e historial): pesos colombianos enteros con punto de miles (25.000)
const formatoMonedaCO = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
function formatearMonto(valor) {
    return formatoMonedaCO.format(Math.round(Number(valor) || 0));
}

// Inverso del formato visual: "50.000" -> 50000 (number). Solo se conservan los dígitos.
function desformatearMonto(texto) {
    const digitos = String(texto ?? '').replace(/\D/g, '');
    return digitos ? Number(digitos) : 0;
}

// UUID v4 para la cabecera X-Idempotency-Key. crypto.randomUUID solo existe en contextos seguros
// (https o localhost); si no está, se arma con crypto.getRandomValues.
function generarUUID() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID();
    }
    const b = window.crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; // versión 4
    b[8] = (b[8] & 0x3f) | 0x80; // variante RFC 4122
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// fetch con reintentos automáticos SOLO ante fallos de red o 502/503/504 (Render dormido o
// Supabase lento). Es seguro reintentar un POST de venta porque lleva la misma clave de
// idempotencia: si el primer envío sí se guardó, el backend devuelve esa misma venta.
async function fetchConReintentos(url, opciones, esperasMs = [1500, 3000]) {
    for (let intento = 0; ; intento++) {
        try {
            const res = await fetch(url, opciones);
            if (![502, 503, 504].includes(res.status) || intento >= esperasMs.length) {
                return res;
            }
        } catch (err) {
            if (intento >= esperasMs.length) throw err;
        }
        await new Promise(resolver => setTimeout(resolver, esperasMs[intento]));
    }
}

// Lee una respuesta fetch de forma segura: el backend .NET puede responder con JSON,
// texto plano o cuerpo vacío. Nunca lanza error por formato; devuelve { ok, texto, datos }.
async function leerRespuesta(res) {
    const texto = await res.text();
    let datos = null;
    try {
        datos = texto ? JSON.parse(texto) : null;
    } catch {
        datos = null; // No era JSON: se usa el texto tal cual
    }
    return { ok: res.ok, texto, datos };
}

// Evita envíos dobles: mientras la petición está en curso el botón queda deshabilitado (con un texto
// de "en curso") y cualquier envío adicional se ignora. Devuelve la función que lo libera, o null si
// ya había un envío en curso.
function bloquearEnvio(elemento, boton, textoEnCurso = 'Guardando...') {
    if (elemento.dataset.enviando === 'true') return null;
    elemento.dataset.enviando = 'true';
    const textoOriginal = boton ? boton.textContent : '';
    if (boton) {
        boton.disabled = true;
        boton.textContent = textoEnCurso;
    }
    return () => {
        elemento.dataset.enviando = 'false';
        if (boton) {
            boton.disabled = false;
            boton.textContent = textoOriginal;
        }
    };
}

// Texto para mostrar al usuario: el "mensaje" del backend si viene en JSON, si no el texto crudo
function mensajeDe({ texto, datos }, porDefecto = 'Error desconocido.') {
    return (datos && datos.mensaje) || texto || porDefecto;
}

document.addEventListener('DOMContentLoaded', () => {
    // Si se está redirigiendo al login, no inicializar el dashboard
    if (!usuarioActual) return;

    const navLinks = document.querySelectorAll('.nav-links a');

    // ==========================================
    // MENÚ LATERAL RESPONSIVE (cajón en pantallas < 900px)
    // ==========================================
    const btnMenu = document.getElementById('btn-menu');
    const overlayMenu = document.getElementById('sidebar-overlay');

    function abrirCerrarMenu(abrir) {
        document.body.classList.toggle('menu-abierto', abrir);
        if (btnMenu) {
            btnMenu.setAttribute('aria-expanded', String(abrir));
            btnMenu.setAttribute('aria-label', abrir ? 'Cerrar menú' : 'Abrir menú');
        }
    }

    if (btnMenu) {
        btnMenu.addEventListener('click', () => abrirCerrarMenu(!document.body.classList.contains('menu-abierto')));
    }
    if (overlayMenu) {
        overlayMenu.addEventListener('click', () => abrirCerrarMenu(false));
    }
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') abrirCerrarMenu(false);
    });
    // Al elegir una sección en el celular, el menú se cierra para mostrar el contenido
    navLinks.forEach(link => link.addEventListener('click', () => abrirCerrarMenu(false)));
    // Si la pantalla vuelve a ser ancha, se quita el estado de cajón abierto
    window.matchMedia('(min-width: 901px)').addEventListener('change', (e) => {
        if (e.matches) abrirCerrarMenu(false);
    });
    const sectionTitle = document.getElementById('section-title');
    const contentBody = document.querySelector('.content-body');

    // --- CONFIGURACIÓN DEL BOTÓN DE CERRAR SESIÓN ---
    const btnCerrarSesion = document.getElementById('btn-cerrar-sesion');
    if (btnCerrarSesion) {
        btnCerrarSesion.addEventListener('click', () => {
            if (confirm('¿Estás seguro de que deseas cerrar sesión?')) {
                Sesion.cerrar();
                window.location.replace('login.html');
            }
        });
    }

    // Identificar el rol en texto para la consola
    const nombreRol = usuarioActual.idRol === 3 ? 'Superusuario' : (usuarioActual.idRol === 2 ? 'Cajero' : 'Administrador');
    console.log(`Usuario conectado con éxito: ${usuarioActual.nombreCompleto} (Rol: ${nombreRol})`);

    // Etiqueta superior derecha: nombre y rol de quien inició sesión (antes era un texto fijo).
    // textContent: el nombre viene de la base de datos y nunca se interpreta como HTML.
    const etiquetaUsuario = document.getElementById('usuario-sesion');
    if (etiquetaUsuario) {
        const nombre = (usuarioActual.nombreCompleto || '').trim();
        etiquetaUsuario.textContent = nombre ? `${nombre} · ${nombreRol}` : `La Micho ${nombreRol}`;
        etiquetaUsuario.title = `${nombre || 'Usuario'} (${nombreRol}) · La Micho Heladería`;
    }

    // --- CONFIGURACIÓN DE INACTIVIDAD (5 MINUTOS) ---
    let temporizadorInactividad;
    const TIEMPO_INACTIVIDAD_MS = 5 * 60 * 1000; // 5 minutos

    function mostrarModalBloqueo() {
        // Evitar duplicar modales si ya está abierto
        if (document.getElementById('modal-bloqueo-inactividad')) return;
        // Se recuerda el bloqueo para que recargar con F5 no lo salte
        Sesion.marcarBloqueada(true);

        const modalHTML = `
            <div id="modal-bloqueo-inactividad" style="position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(62, 39, 35, 0.85); display: flex; justify-content: center; align-items: center; z-index: 9999;">
                <div style="background: white; padding: 30px; border-radius: 8px; box-shadow: 0 4px 20px rgba(0,0,0,0.4); width: 100%; max-width: 400px; text-align: center;">
                    <h3 style="color: var(--color-texto); margin-bottom: 10px;">Sesión Bloqueada por Inactividad</h3>
                    <p style="color: var(--color-texto-suave); font-size: 0.9rem; margin-bottom: 20px;">
                        Han pasado 5 minutos sin actividad. Por seguridad, ingresa tu contraseña para continuar, <b>${escaparHTML(usuarioActual.nombreCompleto)}</b>.
                    </p>
                    <form id="form-desbloqueo" style="display: flex; flex-direction: column; gap: 12px;">
                        
                        <!-- Contenedor del Input de Contraseña con el Icono Ojo -->
                        <div style="position: relative; width: 100%;">
                            <input type="password" id="input-pass-bloqueo" placeholder="Contraseña actual" required style="padding: 10px; padding-right: 40px; border: 1px solid var(--color-borde-fuerte); border-radius: 4px; box-sizing: border-box; width: 100%;">
                            <span id="btn-toggle-bloqueo" style="position: absolute; right: 12px; top: 50%; transform: translateY(-50%); cursor: pointer; font-size: 1.1rem; user-select: none;">👁️</span>
                        </div>

                        <button type="submit" id="btn-submit-desbloquear" style="padding: 10px; background-color: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 4px; font-weight: bold; cursor: pointer;">Desbloquear</button>
                        <button type="button" id="btn-forzar-salir" style="padding: 8px; background: none; border: none; color: var(--color-peligro); cursor: pointer; font-size: 0.85rem;">Cerrar sesión actual</button>
                    </form>
                </div>
            </div>
        `;
        document.body.insertAdjacentHTML('beforeend', modalHTML);

        // --- Lógica del Botón Ojo (Mostrar/Ocultar Contraseña) ---
        const inputPassBloqueo = document.getElementById('input-pass-bloqueo');
        const btnToggleBloqueo = document.getElementById('btn-toggle-bloqueo');

        btnToggleBloqueo.addEventListener('click', () => {
            if (inputPassBloqueo.type === 'password') {
                inputPassBloqueo.type = 'text';
                btnToggleBloqueo.textContent = '🙈';
            } else {
                inputPassBloqueo.type = 'password';
                btnToggleBloqueo.textContent = '👁️';
            }
        });

        // --- Lógica de Desbloqueo ---
        document.getElementById('form-desbloqueo').addEventListener('submit', (e) => {
            e.preventDefault();
            const passwordIngresada = inputPassBloqueo.value;
            const btnSubmit = document.getElementById('btn-submit-desbloquear');

            btnSubmit.textContent = 'Verificando... (Servidor conectando)';
            btnSubmit.disabled = true;
            btnSubmit.style.opacity = '0.7';

            fetch('https://la-micho-heladeria-backend.onrender.com/api/Usuarios/Login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: usuarioActual.email, contrasena: passwordIngresada })
            })
                .then(async res => {
                    if (res.ok) {
                        // El login devuelve un token nuevo (8 h más): se renueva el de la sesión
                        const { datos } = await leerRespuesta(res);
                        if (datos && datos.token) Sesion.guardarToken(datos.token, datos.expiraEn);
                        Sesion.marcarBloqueada(false);
                        document.getElementById('modal-bloqueo-inactividad').remove();
                        reiniciarTemporizadorInactividad();
                    } else {
                        alert('Contraseña incorrecta. Inténtalo de nuevo.');
                        btnSubmit.textContent = 'Desbloquear';
                        btnSubmit.disabled = false;
                        btnSubmit.style.opacity = '1';
                    }
                })
                .catch(() => {
                    alert('Error de conexión con el servidor al verificar credenciales.');
                    btnSubmit.textContent = 'Desbloquear';
                    btnSubmit.disabled = false;
                    btnSubmit.style.opacity = '1';
                });
        });

        document.getElementById('btn-forzar-salir').addEventListener('click', () => {
            Sesion.cerrar();
            window.location.replace('login.html');
        });
    }

    function reiniciarTemporizadorInactividad() {
        // Mientras la sesión está bloqueada la actividad no cuenta
        if (document.getElementById('modal-bloqueo-inactividad')) return;
        Sesion.renovar(); // la actividad extiende el vencimiento de la sesión
        clearTimeout(temporizadorInactividad);
        temporizadorInactividad = setTimeout(mostrarModalBloqueo, TIEMPO_INACTIVIDAD_MS);
    }

    ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'].forEach(evento => {
        window.addEventListener(evento, reiniciarTemporizadorInactividad, true);
    });

    // Si se recargó con la sesión bloqueada, se vuelve a pedir la contraseña
    if (Sesion.estaBloqueada()) {
        mostrarModalBloqueo();
    } else {
        reiniciarTemporizadorInactividad();
    }

    // Cerrar sesión en otra pestaña también la cierra aquí
    window.addEventListener('storage', (e) => {
        if ((e.key === Sesion.CLAVE_USUARIO || e.key === null) && !Sesion.obtener()) {
            window.location.replace('login.html');
        }
    });

    if (usuarioActual.idRol === 2) {
        navLinks.forEach(link => {
            const seccion = link.getAttribute('data-section');
            if (seccion === 'dashboard' || seccion === 'clientes' || seccion === 'producto-mas-vendido') {
                link.parentElement.style.display = 'none';
            }
        });
    }

    // Cada vez que se dibuja una sección se incrementa este contador. Los enlaces de eventos se hacen en
    // un setTimeout; si mientras tanto se dibujó otra sección (p. ej. doble clic en el menú), el
    // temporizador viejo no hace nada. Antes ambos temporizadores enlazaban el MISMO formulario y cada
    // "Guardar" enviaba dos peticiones: la primera creaba el registro y la segunda respondía "ya existe".
    let contadorRender = 0;

    navLinks.forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            const section = link.getAttribute('data-section');
            const miRender = ++contadorRender;
            Sesion.guardarSeccion(section); // al recargar se vuelve a esta sección

            if (usuarioActual.idRol === 2 && (section === 'dashboard' || section === 'clientes' || section === 'producto-mas-vendido')) {
                alert('Acceso denegado. Este módulo está restringido para tu rol.');
                return;
            }

            navLinks.forEach(item => item.classList.remove('active'));
            link.classList.add('active');

            // Cambiar el título superior y el contenido según la opción
            switch (section) {
                case 'Inicio':
                    sectionTitle.textContent = ' Inicio ';
                    let contenidoDashboard = `
                    <div class="card" style="margin-bottom: 20px;">
                    <h3>Bienvenido ${escaparHTML(usuarioActual.nombreCompleto || 'Usuario')}</h3>
                    <p>Selecciona una opcion del menu para iniciar.</p>
                </div>
            `;
                    // Si el usuario es Superusuario (3) o Administrador (1), le mostramos el módulo para crear usuarios
                    if (usuarioActual.idRol === 3 || usuarioActual.idRol === 1) {
                        const opcionesRolHTML = usuarioActual.idRol === 3
                            ? `<option value="1">Administrador / Dueño del local</option>
                   <option value="2">Cajero</option>`
                            : `<option value="2">Cajero</option>`;

                        contenidoDashboard += `
                <div class="card" style="max-width: 600px; margin: 0 auto;">
                    <h3 style="color: var(--color-texto); margin-bottom: 10px;">Crear Nuevo Usuario</h3>
                    <p style="color: var(--color-texto-suave); font-size: 0.9rem; margin-bottom: 15px; line-height: 1.5;">
                        ${usuarioActual.idRol === 3 ? 'Como Superusuario, puedes registrar cuentas para administradores o cajeros.' : 'Como Administrador, puedes registrar cuentas para los cajeros.'}
                    </p>
                    <form id="form-crear-usuario-admin" style="display: flex; flex-direction: column; gap: 12px;">
                        <input type="text" id="nuevo-nombre" placeholder="Nombre completo" required style="padding: 10px 12px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                        <input type="email" id="nuevo-correo" placeholder="Correo electrónico" required style="padding: 10px 12px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                        <input type="password" id="nuevo-contrasena" placeholder="Contraseña (Mín. 8 caracteres, 1 may., 1 núm., 1 especial)" required style="padding: 10px 12px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                        <label for="nuevo-rol" style="font-weight: 500; color: var(--color-texto-suave); font-size: 0.9rem;">Asignar Rol:</label>
                        <select id="nuevo-rol" required style="padding: 10px 12px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                            <option value="" style="background: var(--color-superficie); color: var(--color-texto);">Seleccione un rol...</option>
                            ${opcionesRolHTML}
                        </select>
                        <button type="submit" style="padding: 11px 15px; background: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 6px; font-weight: 600; cursor: pointer; margin-top: 5px; box-shadow: var(--sombra-boton);">Crear Usuario</button>
                    </form>
                </div>
                `;
                    }
                    contentBody.innerHTML = contenidoDashboard;

                    setTimeout(() => {

                        if (miRender !== contadorRender) return; // Se dibujó otra sección: no enlazar dos veces
                        const formCrearUsuario = document.getElementById('form-crear-usuario-admin');
                        if (formCrearUsuario) {
                            const btnCrearUsuario = formCrearUsuario.querySelector('button[type="submit"]');
                            // Bandera para evitar doble envío mientras la petición está en curso
                            let isSubmitting = false;

                            formCrearUsuario.addEventListener('submit', (e) => {
                                e.preventDefault();
                                if (isSubmitting) return;

                                const nombre = document.getElementById('nuevo-nombre').value.trim();
                                const email = document.getElementById('nuevo-correo').value.trim();
                                const contrasena = document.getElementById('nuevo-contrasena').value;
                                const idRol = parseInt(document.getElementById('nuevo-rol').value);

                                const validarPatronContrasena = (pass) => {
                                    const minLength = pass.length >= 8;
                                    const hasUpperCase = /[A-Z]/.test(pass);
                                    const hasNumber = /[0-9]/.test(pass);
                                    const hasSpecialChar = /[^a-zA-Z0-9]/.test(pass);
                                    return minLength && hasUpperCase && hasNumber && hasSpecialChar;
                                };

                                if (!validarPatronContrasena(contrasena)) {
                                    alert('La contraseña debe tener al menos 8 caracteres, incluir una letra mayúscula, un número y un carácter especial.');
                                    return;
                                }

                                const nuevoUsuarioData = {
                                    nombreCompleto: nombre,
                                    email: email,
                                    contrasena: contrasena,
                                    idRol: idRol
                                };

                                // Depuración: JSON que se envía al backend (contraseña oculta)
                                console.log('Registro de usuario - payload:', { ...nuevoUsuarioData, contrasena: '********' });

                                isSubmitting = true;
                                btnCrearUsuario.textContent = 'Creando usuario...';
                                btnCrearUsuario.disabled = true;
                                btnCrearUsuario.style.opacity = '0.7';

                                fetch('https://la-micho-heladeria-backend.onrender.com/api/Usuarios/Registro', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify(nuevoUsuarioData)
                                })
                                    .then(leerRespuesta)
                                    .then(({ ok, texto }) => {
                                        if (ok) {
                                            // Limpiar el formulario antes del aviso para no reenviar el mismo correo
                                            formCrearUsuario.reset();
                                            alert('¡Creado con éxito!');
                                        } else {
                                            alert('Error al crear usuario: ' + texto);
                                        }
                                    })
                                    .catch(err => {
                                        console.error('Error de red:', err);
                                        alert('Error de conexión con el servidor al crear el usuario.');
                                    })
                                    .finally(() => {
                                        isSubmitting = false;
                                        btnCrearUsuario.textContent = 'Crear Usuario';
                                        btnCrearUsuario.disabled = false;
                                        btnCrearUsuario.style.opacity = '1';
                                    });
                            });
                        }
                    }, 100);
                    break;

                case 'inventario':
                    sectionTitle.textContent = 'Inventario de productos';
                    contentBody.innerHTML = `
        <!-- FORMULARIO PARA AGREGAR NUEVO PRODUCTO (oculto para el Cajero) -->
        <div class="card" style="margin-bottom: 20px;${puedeEditarInventario ? '' : ' display: none;'}">
            <h3 style="color: var(--color-texto); margin-bottom: 10px;">Registrar Nuevo Producto</h3>
            <form id="form-crear-producto-inventario" style="display: flex; gap: 10px; margin-top: 15px; flex-wrap: wrap;">
                <input type="text" id="nuevo-prod-nombre" placeholder="Nombre del producto" required style="padding: 10px 12px; flex: 1; min-width: 150px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                <input type="number" id="nuevo-prod-precio" placeholder="Precio" step="0.01" required style="padding: 10px 12px; flex: 1; min-width: 120px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                <input type="number" id="nuevo-prod-stock" placeholder="Stock / Cantidad inicial" min="0" required style="padding: 10px 12px; flex: 1; min-width: 120px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                
                <!-- Input de texto con datalist para escribir o autocompletar la categoría -->
                <div style="flex: 1; min-width: 150px; position: relative;">
                    <input type="text" id="nuevo-prod-categoria" placeholder="Escribe la categoría..." list="lista-categorias-sugeridas" required style="width: 100%; padding: 10px 12px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none; box-sizing: border-box;">
                    <datalist id="lista-categorias-sugeridas"></datalist>
                </div>

                <input type="text" id="nuevo-prod-descripcion" placeholder="Descripción (Opcional)" style="padding: 10px 12px; flex: 1; min-width: 200px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                <button type="submit" style="padding: 10px 18px; background: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 600;">Guardar Producto</button>
            </form>
        </div>

        <!-- FORMULARIO DESPLEGABLE PARA EDITAR PRODUCTO -->
        <div class="card" id="card-formulario-producto" style="margin-bottom: 20px; display: none; background-color: var(--color-fondo); border: 1px solid var(--color-secundario);">
            <h3 id="titulo-form-productos" style="color: var(--color-texto); margin-bottom: 10px;">Editar Producto</h3>
            <form id="form-editar-producto" style="display: flex; gap: 10px; margin-top: 15px; flex-wrap: wrap;">  
                <input type="hidden" id="edit-id">
                <input type="hidden" id="edit-stock-original">
                <input type="text" id="edit-nombre" placeholder="Nombre del producto" required style="padding: 10px 12px; flex: 1; min-width: 150px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                <input type="number" id="edit-precio" placeholder="Precio" step="0.01" required style="padding: 10px 12px; flex: 1; min-width: 120px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                <input type="number" id="edit-stock" placeholder="Stock a agregar" required style="padding: 10px 12px; flex: 1; min-width: 100px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                
                <!-- Input de texto con datalist para edición -->
                <div style="flex: 1; min-width: 150px; position: relative;">
                    <input type="text" id="edit-categoria" placeholder="Escribe la categoría..." list="lista-categorias-sugeridas" required style="width: 100%; padding: 10px 12px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none; box-sizing: border-box;">
                </div>

                <input type="text" id="edit-descripcion" placeholder="Descripción del producto" style="padding: 10px 12px; flex: 1; min-width: 200px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                <button type="submit" style="padding: 10px 18px; background: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 600; box-shadow: var(--sombra-boton);">Actualizar</button>
                <button type="button" id="btn-cancelar-edit" style="padding: 10px 18px; background-color: var(--color-superficie); color: var(--color-texto); border: 1px solid var(--color-borde-fuerte); border-radius: 6px; cursor: pointer; font-weight: 600;">Cancelar</button>
            </form>
        </div>

        <!-- TABLA DE PRODUCTOS EN STOCK -->
        <div class="card">
            <h3 style="color: var(--color-texto); margin-bottom: 10px;">Productos en stock</h3>
            ${puedeEditarInventario ? '' : '<p style="margin: -4px 0 10px; color: var(--color-texto-suave); font-size: 0.9rem;">Modo consulta: solo un Administrador puede cambiar precios y stock.</p>'}
            <div id="contenedor-tabla">
                <p style="padding: 15px; color: var(--color-texto-suave); text-align: center;">Cargando productos...</p>
            </div>
        </div>
    `;

                    let categoriasGlobal = [];
                    function cargarCategoriasDatalist() {
                        return fetch('https://la-micho-heladeria-backend.onrender.com/api/Categorias')
                            .then(res => res.json())
                            .then(categorias => {
                                categoriasGlobal = categorias;
                                const datalist = document.getElementById('lista-categorias-sugeridas');
                                if (datalist) {
                                    datalist.innerHTML = '';
                                    categorias.forEach(cat => {
                                        const nombreCat = cat.nombreCategoria || cat.nombre || '';
                                        if (nombreCat) {
                                            datalist.innerHTML += `<option value="${escaparHTML(nombreCat)}">`;
                                        }
                                    });
                                }
                            })
                            .catch(err => console.error('Error al cargar categorías:', err));
                    }

                    function cargarInventario() {
                        return fetch('https://la-micho-heladeria-backend.onrender.com/api/Productos')
                            .then(response => response.json())
                            .then(productos => {
                                const contenedor = document.getElementById('contenedor-tabla');

                                if (productos.length === 0) {
                                    contenedor.innerHTML = '<p style="padding: 15px; text-align: center; color: var(--color-texto-suave);">No hay productos registrados.</p>';
                                    return;
                                }

                                let tablaHTML = `
                    <div class="tabla-responsive">
                        <table style="width:100%; border-collapse: collapse; margin-top:5px; text-align: left; color: var(--color-texto);">
                            <thead>
                                <tr style="background-color: var(--color-secundario); color: var(--color-texto); border-bottom: 2px solid var(--color-primario);">
                                    <th style="padding: 12px;">ID</th>
                                    <th style="padding: 12px;">Nombre</th>
                                    <th style="padding: 12px;">Precio</th>
                                    <th style="padding: 12px;">Stock</th>
                                    <th style="padding: 12px;">Categoría</th>
                                    ${puedeEditarInventario ? '<th style="padding: 12px; text-align: center;">Acciones</th>' : ''}
                                </tr>
                            </thead>
                            <tbody>
                `;

                                productos.forEach(prod => {
                                    const estiloStock = prod.stock <= 10 ? 'color: var(--color-peligro); font-weight: bold;' : 'color: var(--color-texto);';
                                    const nombreCategoria = prod.idCategoriaNavigation ? (prod.idCategoriaNavigation.nombreCategoria || prod.idCategoriaNavigation.nombre) : 'General';

                                    tablaHTML += `
                        <tr style="border-bottom: 1px solid var(--color-borde); transition: background 0.2s;">
                            <td style="padding: 12px; color: var(--color-texto-suave);">${escaparHTML(prod.id)}</td>
                            <td style="padding: 12px; font-weight: 500;">${escaparHTML(prod.nombre)}</td>
                            <td style="padding: 12px; color: var(--color-exito);">$${escaparHTML(prod.precio)}</td>
                            <td style="padding: 12px; ${estiloStock}">${escaparHTML(prod.stock)}</td>
                            <td style="padding: 12px; color: var(--color-texto-suave);">${escaparHTML(nombreCategoria)}</td>
                            ${puedeEditarInventario ? `<td style="padding: 12px; text-align: center;">
                                <div style="display: flex; gap: 6px; justify-content: center;">
                                    <button class="btn-editar" data-id="${escaparHTML(prod.id)}" data-nombre="${escaparHTML(prod.nombre)}" data-precio="${escaparHTML(prod.precio)}" data-stock="${escaparHTML(prod.stock)}" data-catanombre="${escaparHTML(nombreCategoria !== 'General' ? nombreCategoria : '')}" data-descripcion="${escaparHTML(prod.descripcion || '')}" style="padding: 6px 12px; background-color: var(--color-secundario); color: var(--color-texto); border: none; border-radius: 6px; cursor: pointer; font-weight: 500;">Editar</button>
                                    <button class="btn-eliminar-producto" data-id="${prod.id}" style="padding: 6px 12px; background-color: var(--color-peligro); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 500;">Eliminar</button>
                                </div>
                            </td>` : ''}
                        </tr>
                    `;
                                });

                                tablaHTML += `</tbody></table></div>`;
                                contenedor.innerHTML = tablaHTML;

                                // Evento para abrir el formulario de edición
                                document.querySelectorAll('.btn-editar').forEach(btn => {
                                    btn.addEventListener('click', (e) => {
                                        const id = e.target.getAttribute('data-id');
                                        const nombre = e.target.getAttribute('data-nombre');
                                        const precio = e.target.getAttribute('data-precio');
                                        const stockactual = e.target.getAttribute('data-stock');
                                        const catNombre = e.target.getAttribute('data-catanombre');
                                        const descripcion = e.target.getAttribute('data-descripcion');

                                        document.getElementById('card-formulario-producto').style.display = 'block';
                                        document.getElementById('edit-id').value = id;
                                        document.getElementById('edit-stock-original').value = stockactual;
                                        document.getElementById('edit-nombre').value = nombre;
                                        document.getElementById('edit-precio').value = precio;
                                        document.getElementById('edit-stock').value = '';
                                        document.getElementById('edit-categoria').value = catNombre;
                                        document.getElementById('edit-descripcion').value = descripcion;

                                        window.scrollTo({ top: 0, behavior: 'smooth' });
                                    });
                                });

                                // Evento para Eliminar producto de la base de datos
                                document.querySelectorAll('.btn-eliminar-producto').forEach(btn => {
                                    btn.addEventListener('click', (e) => {
                                        const idProducto = e.target.getAttribute('data-id');

                                        if (confirm('¿Estás seguro de que deseas eliminar este producto del inventario?')) {
                                            fetch(`https://la-micho-heladeria-backend.onrender.com/api/Productos/${idProducto}`, {
                                                method: 'DELETE'
                                            })
                                                .then(response => {
                                                    if (response.ok) {
                                                        cargarInventario().then(() => alert('¡Producto eliminado con éxito!'));
                                                    } else {
                                                        alert('No se pudo eliminar el producto (puede estar asociado a ventas registradas).');
                                                    }
                                                })
                                                .catch(err => console.error('Error en DELETE Producto:', err));
                                        }
                                    });
                                });
                            })
                            .catch(error => {
                                console.error('Error al cargar los productos:', error);
                                document.getElementById('contenedor-tabla').innerHTML = '<p style="padding: 15px; color: var(--color-peligro); text-align: center;">Error al cargar los productos.</p>';
                            });
                    }

                    cargarCategoriasDatalist();
                    cargarInventario();

                    setTimeout(() => {

                        if (miRender !== contadorRender) return; // Se dibujó otra sección: no enlazar dos veces
                        // Función auxiliar para obtener el ID de la categoría por texto (o crearla automáticamente si no existe)
                        async function obtenerOidCrearCategoria(nombreCatTexto) {
                            if (!nombreCatTexto) return null;
                            const catEncontrada = categoriasGlobal.find(c => {
                                const n = c.nombreCategoria || c.nombre || '';
                                return n.toLowerCase() === nombreCatTexto.toLowerCase();
                            });

                            if (catEncontrada) {
                                return catEncontrada.id;
                            } else {
                                try {
                                    const response = await fetch('https://la-micho-heladeria-backend.onrender.com/api/Categorias', {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({ nombreCategoria: nombreCatTexto })
                                    });
                                    const { ok, texto, datos } = await leerRespuesta(response);
                                    if (ok && datos && datos.id) {
                                        categoriasGlobal.push(datos);
                                        return datos.id;
                                    }
                                    if (!ok) {
                                        console.warn('POST Categoría no exitoso, se busca en la lista actual:', texto);
                                    }
                                    // Sin la categoría en la respuesta (o ya existía): se recarga la lista y se busca por nombre
                                    const lista = await leerRespuesta(await fetch('https://la-micho-heladeria-backend.onrender.com/api/Categorias'));
                                    if (Array.isArray(lista.datos)) {
                                        categoriasGlobal = lista.datos;
                                        const creada = categoriasGlobal.find(c => (c.nombreCategoria || c.nombre || '').toLowerCase() === nombreCatTexto.toLowerCase());
                                        if (creada) return creada.id;
                                    }
                                } catch (e) {
                                    console.error('Error al crear categoría automáticamente:', e);
                                }
                            }
                            return null;
                        }

                        // Lógica para Crear Nuevo Producto
                        const formCrearProd = document.getElementById('form-crear-producto-inventario');
                        if (formCrearProd) {
                            formCrearProd.addEventListener('submit', async (e) => {
                                e.preventDefault();
                                // Bloqueo inmediato (antes de crear la categoría, que también es asíncrona)
                                const liberar = bloquearEnvio(formCrearProd, formCrearProd.querySelector('button[type="submit"]'));
                                if (!liberar) return;

                                const textoCat = document.getElementById('nuevo-prod-categoria').value.trim();
                                const idCat = await obtenerOidCrearCategoria(textoCat);
                                if (!idCat) {
                                    liberar();
                                    alert('No se pudo obtener ni crear la categoría "' + textoCat + '". El producto no se registró.');
                                    return;
                                }

                                const nuevoProductoData = {
                                    nombre: document.getElementById('nuevo-prod-nombre').value.trim(),
                                    precio: parseFloat(document.getElementById('nuevo-prod-precio').value),
                                    stock: parseInt(document.getElementById('nuevo-prod-stock').value),
                                    idCategoria: idCat,
                                    descripcion: document.getElementById('nuevo-prod-descripcion').value.trim(),
                                    activo: true
                                };

                                fetch('https://la-micho-heladeria-backend.onrender.com/api/Productos', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify(nuevoProductoData)
                                })
                                    .then(leerRespuesta)
                                    .then(respuesta => {
                                        const { ok, datos } = respuesta;
                                        if (ok) {
                                            formCrearProd.reset();
                                            // yaExistia: era un envío repetido del mismo producto; ya está guardado
                                            const aviso = datos && datos.yaExistia ? datos.mensaje : '¡Creado con éxito!';
                                            Promise.all([cargarCategoriasDatalist(), cargarInventario()])
                                                .then(() => alert(aviso));
                                        } else {
                                            alert('Error al crear el producto: ' + mensajeDe(respuesta));
                                        }
                                    })
                                    .catch(err => {
                                        console.error('Error en POST Producto:', err);
                                        alert('No se pudo contactar al servidor. Revise el inventario antes de reintentar.');
                                    })
                                    .finally(liberar);
                            });
                        }

                        // Lógica para Editar / Actualizar Producto
                        const formEditar = document.getElementById('form-editar-producto');
                        const btnCancelar = document.getElementById('btn-cancelar-edit');

                        if (btnCancelar) {
                            btnCancelar.addEventListener('click', () => {
                                document.getElementById('card-formulario-producto').style.display = 'none';
                                formEditar.reset();
                            });
                        }

                        if (formEditar) {
                            formEditar.addEventListener('submit', async (e) => {
                                e.preventDefault();
                                const liberar = bloquearEnvio(formEditar, formEditar.querySelector('button[type="submit"]'));
                                if (!liberar) return;
                                const id = document.getElementById('edit-id').value;
                                const stockOriginal = parseInt(document.getElementById('edit-stock-original').value) || 0;
                                const cantidadIngresada = parseInt(document.getElementById('edit-stock').value) || 0;
                                const stockFinal = stockOriginal + cantidadIngresada;

                                const textoCat = document.getElementById('edit-categoria').value.trim();
                                const idCat = await obtenerOidCrearCategoria(textoCat);
                                if (!idCat) {
                                    liberar();
                                    alert('No se pudo obtener ni crear la categoría "' + textoCat + '". El producto no se actualizó.');
                                    return;
                                }

                                const productoActualizado = {
                                    id: parseInt(id),
                                    nombre: document.getElementById('edit-nombre').value,
                                    precio: parseFloat(document.getElementById('edit-precio').value),
                                    stock: stockFinal,
                                    idCategoria: idCat,
                                    descripcion: document.getElementById('edit-descripcion').value,
                                    activo: true
                                };

                                fetch(`https://la-micho-heladeria-backend.onrender.com/api/Productos/${id}`, {
                                    method: 'PUT',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify(productoActualizado)
                                })
                                    .then(leerRespuesta)
                                    .then(({ ok, texto }) => {
                                        if (ok) {
                                            document.getElementById('card-formulario-producto').style.display = 'none';
                                            formEditar.reset();
                                            Promise.all([cargarCategoriasDatalist(), cargarInventario()])
                                                .then(() => alert(`Producto actualizado con éxito (Anterior: ${stockOriginal} + Agregados: ${cantidadIngresada} = Total: ${stockFinal})`));
                                        } else {
                                            alert('Error al actualizar producto: ' + texto);
                                        }
                                    })
                                    .catch(err => console.error('Error en PUT Producto:', err))
                                    .finally(liberar);
                            });
                        }
                    }, 100);
                    break;

                // ======================================================================
                // [CLIENTES DESHABILITADO] Módulo "Gestión de Clientes" comentado (no borrado) para
                // retomarlo después: quitar los '// ' de este bloque y el comentario del menú en index.html.
                // ======================================================================
                // case 'clientes':
                    // sectionTitle.textContent = 'Gestión de Clientes';
                    // contentBody.innerHTML = `
        // <!-- FORMULARIO DESPLEGABLE (ACORDEÓN) PARA EDITAR CLIENTE -->
        // <div class="card" id="card-formulario-cliente" style="margin-bottom: 20px; display: none; background-color: var(--color-fondo); border: 1px solid var(--color-secundario);">
            // <h3 id="titulo-form-clientes" style="color: var(--color-texto); margin-bottom: 10px;">Editar Cliente</h3>
            // <form id="form-editar-cliente" style="display: flex; gap: 10px; margin-top: 15px; flex-wrap: wrap;">  
                // <input type="hidden" id="edit-cliente-id">
                // <input type="text" id="edit-cliente-nombre" placeholder="Nombre completo" required style="padding: 10px 12px; flex: 1; min-width: 150px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                // <input type="text" id="edit-cliente-cedula" placeholder="Cédula" required style="padding: 10px 12px; flex: 1; min-width: 130px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">   
                // <input type="text" id="edit-cliente-telefono" placeholder="Número de teléfono" required style="padding: 10px 12px; flex: 1; min-width: 130px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                // <input type="email" id="edit-cliente-email" placeholder="Correo electrónico" style="padding: 10px 12px; flex: 1; min-width: 180px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                // <input type="text" id="edit-cliente-direccion" placeholder="Dirección" required style="padding: 10px 12px; flex: 1; min-width: 150px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                // <button type="submit" style="padding: 10px 18px; background: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 600; box-shadow: var(--sombra-boton);">Actualizar</button>
                // <button type="button" id="btn-cancelar-edit-cliente" style="padding: 10px 18px; background-color: var(--color-superficie); color: var(--color-texto); border: 1px solid var(--color-borde-fuerte); border-radius: 6px; cursor: pointer; font-weight: 600;">Cancelar</button>
            // </form>
        // </div>

        // <!-- FORMULARIO PARA REGISTRAR NUEVO CLIENTE -->
        // <div class="card" style="margin-bottom: 20px;">
            // <h3 style="color: var(--color-texto); margin-bottom: 10px;">Registrar nuevo Cliente</h3>
            // <form id="form-cliente" style="display: flex; gap: 10px; margin-top: 15px; flex-wrap: wrap;">
                // <input type="text" id="nombre-cliente" placeholder="Nombre completo" required style="padding: 10px 12px; flex: 1; min-width: 150px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                // <input type="text" id="cedula-cliente" placeholder="Cédula" required style="padding: 10px 12px; flex: 1; min-width: 150px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">   
                // <input type="text" id="telefono-cliente" placeholder="Número de teléfono" required style="padding: 10px 12px; flex: 1; min-width: 150px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                // <input type="email" id="email-cliente" placeholder="Correo electrónico" style="padding: 10px 12px; flex: 1; min-width: 200px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                // <input type="text" id="direccion-cliente" placeholder="Dirección" required style="padding: 10px 12px; flex: 1; min-width: 150px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
                // <button type="submit" style="padding: 10px 18px; background: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 600;">Guardar cliente</button>
            // </form>
        // </div>

        // <!-- TABLA DE CLIENTES Y FILTRO -->
        // <div class="card">
            // <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 15px;">
                // <h3 style="margin: 0; color: var(--color-texto);">Clientes Registrados</h3>
                // <input type="text" id="input-buscar-cliente-tabla" placeholder="Buscar cliente por nombre o cédula..." style="padding: 10px 12px; width: 280px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none;">
            // </div>
            // <div id="contenedor-tabla-clientes">
                // <p style="padding: 15px; color: var(--color-texto-suave); text-align: center;">Cargando clientes...</p>
            // </div>
        // </div>
    // `;

                    // let listaClientesGlobal = [];
                    // // Conjunto para almacenar los IDs de los clientes eliminados de la vista principal en esta sesión
                    // let idsClientesEliminados = JSON.parse(localStorage.getItem('clientesEliminadosUI') || '[]');

                    // function cargarClientes() {
                        // return fetch('https://la-micho-heladeria-backend.onrender.com/api/Clientes')
                            // .then(response => response.json())
                            // .then(clientes => {
                                // // Filtramos para excluir permanentemente de la vista aquellos cuyo ID esté en la lista de eliminados
                                // listaClientesGlobal = clientes.filter(c => !idsClientesEliminados.includes(c.id));
                                // renderizarTablaClientes(listaClientesGlobal);
                            // })
                            // .catch(error => {
                                // console.error('Error al cargar los clientes:', error);
                                // document.getElementById('contenedor-tabla-clientes').innerHTML = '<p style="padding: 15px; color: var(--color-peligro); text-align: center;">Error al cargar los clientes.</p>';
                            // });
                    // }

                    // function renderizarTablaClientes(clientesAMostrar) {
                        // const contenedor = document.getElementById('contenedor-tabla-clientes');

                        // if (clientesAMostrar.length === 0) {
                            // contenedor.innerHTML = '<p style="padding: 15px; text-align: center; color: var(--color-texto-suave);">No hay clientes para mostrar.</p>';
                            // return;
                        // }

                        // let tablaHTML = `
            // <div class="tabla-responsive">
                // <table style="width:100%; border-collapse: collapse; margin-top:5px; text-align: left; color: var(--color-texto);">
                    // <thead>
                        // <tr style="background-color: var(--color-secundario); color: var(--color-texto); border-bottom: 2px solid var(--color-primario);">
                            // <th style="padding: 12px;">ID</th>
                            // <th style="padding: 12px;">Cedula</th>
                            // <th style="padding: 12px;">Nombre</th>
                            // <th style="padding: 12px;">Teléfono</th>
                            // <th style="padding: 12px;">E-mail</th>
                            // <th style="padding: 12px; text-align: center;">Acciones</th>
                        // </tr>
                    // </thead>
                    // <tbody>
        // `;

                        // clientesAMostrar.forEach(cli => {
                            // tablaHTML += `
                // <tr style="border-bottom: 1px solid var(--color-borde); transition: background 0.2s;">
                    // <td style="padding: 12px; color: var(--color-texto-suave);">${escaparHTML(cli.id)}</td>
                    // <td style="padding: 12px;">${escaparHTML(cli.cedula)}</td>
                    // <td style="padding: 12px; font-weight: 500;">${escaparHTML(cli.nombre)}</td>
                    // <td style="padding: 12px; color: var(--color-texto-suave);">${escaparHTML(cli.telefono || 'N/A')}</td>
                    // <td style="padding: 12px; color: var(--color-texto-suave);">${escaparHTML(cli.email || 'N/A')}</td>
                    // <td style="padding: 12px; text-align: center;">
                        // <div style="display: flex; gap: 6px; justify-content: center;">
                            // <button class="btn-editar-cliente" data-id="${escaparHTML(cli.id)}" data-cedula="${escaparHTML(cli.cedula)}" data-nombre="${escaparHTML(cli.nombre)}" data-telefono="${escaparHTML(cli.telefono || '')}" data-email="${escaparHTML(cli.email || '')}" data-direccion="${escaparHTML(cli.direccion || '')}" style="padding: 6px 12px; background-color: var(--color-secundario); color: var(--color-texto); border: none; border-radius: 6px; cursor: pointer; font-weight: 500;">Editar</button>
                            // <button class="btn-eliminar-cliente" data-id="${cli.id}" style="padding: 6px 12px; background-color: var(--color-peligro); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 500;">Eliminar</button>
                        // </div>
                    // </td>
                // </tr>
            // `;
                        // });

                        // tablaHTML += `</tbody></table></div>`;
                        // contenedor.innerHTML = tablaHTML;

                        // // Evento para Editar (Desplegar acordeón)
                        // document.querySelectorAll('.btn-editar-cliente').forEach(btn => {
                            // btn.addEventListener('click', (e) => {
                                // const id = e.target.getAttribute('data-id');
                                // const cedula = e.target.getAttribute('data-cedula');
                                // const nombre = e.target.getAttribute('data-nombre');
                                // const telefono = e.target.getAttribute('data-telefono');
                                // const email = e.target.getAttribute('data-email');
                                // const direccion = e.target.getAttribute('data-direccion');

                                // document.getElementById('card-formulario-cliente').style.display = 'block';
                                // document.getElementById('edit-cliente-id').value = id;
                                // document.getElementById('edit-cliente-cedula').value = cedula;
                                // document.getElementById('edit-cliente-nombre').value = nombre;
                                // document.getElementById('edit-cliente-telefono').value = telefono;
                                // document.getElementById('edit-cliente-email').value = email;
                                // document.getElementById('edit-cliente-direccion').value = direccion;

                                // window.scrollTo({ top: 0, behavior: 'smooth' });
                            // });
                        // });

                        // // Evento para Eliminar de la lista principal (permanente en la vista, intacto en la base de datos)
                        // document.querySelectorAll('.btn-eliminar-cliente').forEach(btn => {
                            // btn.addEventListener('click', (e) => {
                                // const idCliente = parseInt(e.target.getAttribute('data-id'));

                                // if (confirm('¿Estás seguro de que deseas eliminar este cliente de la lista? (Permanecerá guardado en la base de datos por seguridad de las ventas).')) {
                                    // if (!idsClientesEliminados.includes(idCliente)) {
                                        // idsClientesEliminados.push(idCliente);
                                        // localStorage.setItem('clientesEliminadosUI', JSON.stringify(idsClientesEliminados));
                                    // }

                                    // listaClientesGlobal = listaClientesGlobal.filter(c => c.id !== idCliente);

                                    // // Validar si hay texto en el buscador para aplicar el filtro actual
                                    // const textoBusqueda = document.getElementById('input-buscar-cliente-tabla').value.toLowerCase().trim();
                                    // if (textoBusqueda) {
                                        // const filtrados = listaClientesGlobal.filter(cli =>
                                            // cli.cedula.toLowerCase().includes(textoBusqueda) ||
                                            // cli.nombre.toLowerCase().includes(textoBusqueda)
                                        // );
                                        // renderizarTablaClientes(filtrados);
                                    // } else {
                                        // renderizarTablaClientes(listaClientesGlobal);
                                    // }

                                    // alert('Cliente eliminado de la lista principal con éxito.');
                                // }
                            // });
                        // });
                    // }

                    // cargarClientes();

                    // setTimeout(() => {

                        // if (miRender !== contadorRender) return; // Se dibujó otra sección: no enlazar dos veces
                        // // Buscador en tiempo real por Cédula o Nombre
                        // const inputBusqueda = document.getElementById('input-buscar-cliente-tabla');
                        // if (inputBusqueda) {
                            // inputBusqueda.addEventListener('input', (e) => {
                                // const texto = e.target.value.toLowerCase().trim();
                                // const resultados = listaClientesGlobal.filter(cli =>
                                    // cli.cedula.toLowerCase().includes(texto) ||
                                    // cli.nombre.toLowerCase().includes(texto)
                                // );
                                // renderizarTablaClientes(resultados);
                            // });
                        // }

                        // // 1. Registrar Nuevo Cliente con validación de error (Cédula duplicada)
                        // const formCliente = document.getElementById('form-cliente');
                        // if (formCliente) {
                            // formCliente.addEventListener('submit', (e) => {
                                // e.preventDefault();
                                // const liberar = bloquearEnvio(formCliente, formCliente.querySelector('button[type="submit"]'));
                                // if (!liberar) return;

                                // const nuevoCliente = {
                                    // nombre: document.getElementById('nombre-cliente').value,
                                    // cedula: document.getElementById('cedula-cliente').value,
                                    // telefono: document.getElementById('telefono-cliente').value,
                                    // email: document.getElementById('email-cliente').value,
                                    // direccion: document.getElementById('direccion-cliente').value
                                // };

                                // fetch('https://la-micho-heladeria-backend.onrender.com/api/Clientes', {
                                    // method: 'POST',
                                    // headers: { 'Content-Type': 'application/json' },
                                    // body: JSON.stringify(nuevoCliente)
                                // })
                                    // .then(leerRespuesta)
                                    // .then(respuesta => {
                                        // if (respuesta.ok) {
                                            // formCliente.reset();
                                            // // yaExistia: era un envío repetido del mismo cliente; ya está guardado
                                            // const aviso = respuesta.datos && respuesta.datos.yaExistia ? respuesta.datos.mensaje : '¡Creado con éxito!';
                                            // cargarClientes().then(() => alert(aviso));
                                        // } else {
                                            // alert(mensajeDe(respuesta));
                                        // }
                                    // })
                                    // .catch(err => {
                                        // console.error('Error en POST Cliente:', err);
                                        // alert('No se pudo contactar al servidor. Revise la lista de clientes antes de reintentar.');
                                    // })
                                    // .finally(liberar);
                            // });
                        // }

                        // // 2. Editar / Actualizar Cliente Existente
                        // const formEditarCliente = document.getElementById('form-editar-cliente');
                        // const btnCancelarEditCliente = document.getElementById('btn-cancelar-edit-cliente');

                        // if (btnCancelarEditCliente) {
                            // btnCancelarEditCliente.addEventListener('click', () => {
                                // document.getElementById('card-formulario-cliente').style.display = 'none';
                                // formEditarCliente.reset();
                            // });
                        // }

                        // if (formEditarCliente) {
                            // formEditarCliente.addEventListener('submit', (e) => {
                                // e.preventDefault();
                                // const liberar = bloquearEnvio(formEditarCliente, formEditarCliente.querySelector('button[type="submit"]'));
                                // if (!liberar) return;
                                // const id = document.getElementById('edit-cliente-id').value;

                                // const clienteActualizado = {
                                    // id: parseInt(id),
                                    // nombre: document.getElementById('edit-cliente-nombre').value,
                                    // cedula: document.getElementById('edit-cliente-cedula').value,
                                    // telefono: document.getElementById('edit-cliente-telefono').value,
                                    // email: document.getElementById('edit-cliente-email').value,
                                    // direccion: document.getElementById('edit-cliente-direccion').value
                                // };

                                // fetch(`https://la-micho-heladeria-backend.onrender.com/api/Clientes/${id}`, {
                                    // method: 'PUT',
                                    // headers: { 'Content-Type': 'application/json' },
                                    // body: JSON.stringify(clienteActualizado)
                                // })
                                    // .then(leerRespuesta)
                                    // .then(respuesta => {
                                        // if (respuesta.ok) {
                                            // document.getElementById('card-formulario-cliente').style.display = 'none';
                                            // formEditarCliente.reset();
                                            // cargarClientes().then(() => alert('¡Cliente actualizado con éxito!'));
                                        // } else {
                                            // alert('Error al actualizar: ' + mensajeDe(respuesta));
                                        // }
                                    // })
                                    // .catch(err => console.error('Error en PUT Cliente:', err))
                                    // .finally(liberar);
                            // });
                        // }
                    // }, 100);
                    // break;
                case 'pos':
                    sectionTitle.textContent = 'Punto de Venta (POS)';
                    // [MODIFICACIÓN UI/UX]: Rejilla POS adaptada a modo oscuro, contrastes correctos y tarjetas estilizadas
                    contentBody.innerHTML = `
        <!-- MESAS: cada mesa abierta es un cuadro; al tocarlo se abre su pedido para agregar productos o cobrar.
             Los pedidos se guardan en el servidor (sobreviven a F5 y se ven desde otras cajas). -->
        <div class="card" style="margin-bottom: 20px;">
            <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;">
                <h3 style="margin: 0; color: var(--color-texto);">Mesas</h3>
                <div style="display: flex; flex-wrap: wrap; gap: 8px; flex: 1 1 300px; justify-content: flex-end;">
                    <input type="number" id="input-numero-mesa" min="1" max="999" inputmode="numeric" placeholder="# Mesa" title="Número de mesa" style="flex: 0 0 90px; width: 90px; padding: 9px 10px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none; box-sizing: border-box;">
                    <input type="text" id="input-nombre-mesa" maxlength="60" placeholder="Cliente o familia (opcional)" style="flex: 1 1 160px; max-width: 240px; padding: 9px 12px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none; box-sizing: border-box;">
                    <button type="button" id="btn-abrir-mesa" style="padding: 9px 16px; background: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 600;">Abrir mesa</button>
                    <button type="button" id="btn-recargar-mesas" title="Actualizar mesas" style="padding: 9px 12px; background: var(--color-superficie); color: var(--color-texto); border: 1px solid var(--color-borde); border-radius: 6px; cursor: pointer; font-weight: 600;">↻</button>
                </div>
            </div>
            <div id="tablero-mesas" class="tablero-mesas">
                <span style="color: var(--color-texto-suave);">Cargando mesas...</span>
            </div>
        </div>
        <div class="grid-pos">
            <div class="card">
                <h3 style="color: var(--color-texto);">Venta de mostrador</h3>
                <div class="fila-agregar-producto" style="display: flex; flex-wrap: wrap; gap: 10px; margin-top: 15px; margin-bottom: 15px;">
                    <div style="flex: 2 1 220px; position: relative;">
                        <input type="text" id="input-buscar-producto" placeholder="Escribe para buscar por iniciales o nombre..." list="lista-sugerencias-productos" style="width: 100%; padding: 10px 12px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); box-sizing: border-box; outline: none;">
                        <datalist id="lista-sugerencias-productos">
                        </datalist>
                        <input type="hidden" id="producto-seleccionado-id" value="">
                    </div>
                    <input type="number" id="cantidad-producto" value="1" min="1" style="padding: 10px; width: 80px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); text-align: center; outline: none;">
                    <button type="button" id="btn-agregar-carrito" style="padding: 10px 18px; background: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 600;">Agregar</button>
                </div>
                <h4 id="titulo-carrito" style="color: var(--color-texto); margin-top: 20px; margin-bottom: 10px;">Carrito de Compras</h4>
                <div class="tabla-responsive">
                    <table class="tabla-carrito" style="width:100%; border-collapse: collapse; text-align: left; color: var(--color-texto);">
                        <thead>
                            <tr style="background-color: var(--color-secundario); color: var(--color-texto); border-bottom: 2px solid var(--color-primario);">
                                <th style="padding: 10px;">Producto</th>
                                <th style="padding: 10px;">Precio</th>
                                <th style="padding: 10px; text-align: center;">Cantidad</th>
                                <th style="padding: 10px;">Subtotal</th> 
                                <th style="padding: 10px; text-align: center;">Acciones</th>
                            </tr>
                        </thead>
                        <tbody id="carrito-body">
                            <tr><td colspan="5" style="padding: 15px; text-align: center; color: var(--color-texto-suave);">No hay productos en el carrito.</td></tr>
                        </tbody>
                    </table>
                </div>
            </div>
            <div class="card">
                <h3 style="color: var(--color-texto);">Datos de la venta</h3>
                <!-- [CLIENTES DESHABILITADO] Buscador y registro rápido de clientes en el POS.
                     Se conserva el input oculto "cliente-seleccionado-id" vacío: la venta va al cliente genérico.
                <div style="margin-top: 15px; margin-bottom: 15px;">
                    <label style="display: block; margin-bottom: 5px; font-weight: 500; color: var(--color-texto-suave); font-size: 0.9rem;">Buscar Cliente (Opcional):</label>
                    <div style="display: flex; gap: 8px;">
                        <input type="text" id="busqueda-cedula" placeholder="Digite la cédula..." style="padding: 10px 12px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); flex: 1; outline: none;">
                        <button type="button" id="btn-buscar-cliente" style="padding: 10px 14px; background-color: var(--color-secundario); color: var(--color-texto); border: none; border-radius: 6px; cursor: pointer; font-weight: 600;">Buscar</button>
                    </div>
                </div>

                <div id="info-cliente-container" style="margin-bottom: 15px; padding: 12px; background: var(--color-exito-suave); border-radius: 6px; border: 1px solid var(--color-exito); display: none;">
                    <p style="margin: 0; color: var(--color-exito); font-weight: 500;" id="texto-cliente-encontrado"></p>
                    <button type="button" id="btn-cambiar-cliente" style="margin-top: 6px; background: none; border: none; color: var(--color-primario-texto); cursor: pointer; padding: 0; font-size: 0.85rem;">Cambiar cliente</button>
                </div>

                <div id="form-nuevo-cliente-pos" style="margin-bottom: 15px; padding: 12px; background: var(--color-acento-suave); border-radius: 6px; border: 1px solid var(--color-acento); display: none;">
                    <h4 style="margin: 0 0 8px 0; color: var(--color-advertencia-texto); font-size: 0.95rem;">Cliente no encontrado. Regístrese aquí:</h4>
                    <input type="text" id="pos-nuevo-nombre" placeholder="Nombre completo" required style="width: 100%; padding: 8px 10px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); margin-bottom: 8px; box-sizing: border-box; outline: none;">
                    <input type="text" id="pos-nuevo-telefono" placeholder="Número de teléfono" required style="width: 100%; padding: 8px 10px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); margin-bottom: 8px; box-sizing: border-box; outline: none;">
                    <input type="email" id="pos-nuevo-email" placeholder="Correo electrónico" style="width: 100%; padding: 8px 10px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); margin-bottom: 8px; box-sizing: border-box; outline: none;">
                    <input type="text" id="pos-nuevo-direccion" placeholder="Dirección" required style="width: 100%; padding: 8px 10px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); margin-bottom: 8px; box-sizing: border-box; outline: none;">
                    <button type="button" id="btn-registrar-rapido" style="width: 100%; padding: 9px; background-color: var(--color-acento); color: var(--color-texto); border: none; border-radius: 6px; font-weight: 600; cursor: pointer;">Registrar y Seleccionar</button>
                </div>
                FIN BUSCADOR DE CLIENTES DESHABILITADO -->

                <input type="hidden" id="cliente-seleccionado-id" value="">

                <div style="background-color: var(--color-fondo); padding: 15px; border-radius: 8px; margin-bottom: 15px; border: 1px solid var(--color-borde);">
                    <h4 style="margin: 0 0 10px 0; color: var(--color-texto);">Resumen y Pago</h4>
                    <p style="font-size: 1.2rem; font-weight: bold; margin: 0 0 12px 0; color: var(--color-primario-texto);">Total: $<span id="span-total">0</span></p>
                    
                    <div style="margin-bottom: 10px;">
                        <label style="display: block; font-size: 0.85rem; margin-bottom: 4px; font-weight: 500; color: var(--color-texto-suave);">Método de Pago:</label>
                        <select id="select-metodo-pago" style="width: 100%; padding: 9px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); margin-bottom: 10px; box-sizing: border-box; outline: none;">
                            <option value="Efectivo" style="background: var(--color-superficie); color: var(--color-texto);">Efectivo</option>
                            <option value="Transferencia" style="background: var(--color-superficie); color: var(--color-texto);">Transferencia</option>
                            <option value="Datáfono" style="background: var(--color-superficie); color: var(--color-texto);">Datáfono</option>
                        </select>

                        <label style="display: block; font-size: 0.85rem; margin-bottom: 4px; font-weight: 500; color: var(--color-texto-suave);">Monto Recibido / Pagado:</label>
                        <input type="text" inputmode="numeric" autocomplete="off" id="input-monto-pago" placeholder="0" style="width: 100%; padding: 9px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); box-sizing: border-box; outline: none;">
                    </div>
                    
                    <p style="font-size: 1rem; font-weight: bold; margin: 12px 0 0 0; color: var(--color-exito);">Cambio (Vueltos): $<span id="span-cambio">0</span></p>
                </div>
                <button type="button" id="btn-procesar-venta" style="width: 100%; padding: 12px; background: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 6px; font-weight: 600; cursor: pointer; margin-bottom: 8px; box-shadow: var(--sombra-boton);">Procesar Venta</button>
                <button type="button" id="btn-cancelar-venta" style="width: 100%; padding: 10px; background-color: var(--color-superficie); color: var(--color-texto); border: 1px solid var(--color-borde-fuerte); border-radius: 6px; font-weight: 600; cursor: pointer;">Cancelar Venta</button>
            </div>
        </div>

        <!-- APARTADO DE LA MESA: pedido (agregar, +/−, quitar) y pago. "Listo" solo cierra: todo ya está guardado. -->
        <div id="modal-mesa" class="modal-mesa" role="dialog" aria-modal="true" aria-labelledby="modal-mesa-titulo" style="display: none;">
            <div class="modal-mesa-caja card">
                <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 10px;">
                    <div>
                        <h3 id="modal-mesa-titulo" style="margin: 0; color: var(--color-texto);">Mesa</h3>
                        <div id="modal-mesa-nombre" style="color: var(--color-texto-suave); margin-top: 2px;"></div>
                    </div>
                    <button type="button" id="btn-cerrar-modal-mesa" title="Cerrar (el pedido queda guardado)" style="padding: 6px 12px; background: var(--color-superficie); color: var(--color-texto); border: 1px solid var(--color-borde); border-radius: 6px; cursor: pointer; font-weight: 700;">✕</button>
                </div>

                <div class="fila-agregar-producto" style="display: flex; flex-wrap: wrap; gap: 10px; margin-top: 15px;">
                    <input type="text" id="input-producto-mesa" list="lista-sugerencias-productos" autocomplete="off" placeholder="Buscar producto para esta mesa..." style="flex: 2 1 220px; padding: 10px 12px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); box-sizing: border-box; outline: none;">
                    <input type="hidden" id="producto-mesa-id" value="">
                    <input type="number" id="cantidad-producto-mesa" value="1" min="1" style="padding: 10px; width: 80px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); text-align: center; outline: none;">
                    <button type="button" id="btn-agregar-mesa" style="padding: 10px 18px; background: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 600;">Agregar</button>
                </div>

                <div class="tabla-responsive" style="margin-top: 12px;">
                    <table class="tabla-carrito" style="width:100%; border-collapse: collapse; text-align: left; color: var(--color-texto);">
                        <thead>
                            <tr style="background-color: var(--color-secundario); color: var(--color-texto); border-bottom: 2px solid var(--color-primario);">
                                <th style="padding: 10px;">Producto</th>
                                <th style="padding: 10px;">Precio</th>
                                <th style="padding: 10px; text-align: center;">Cantidad</th>
                                <th style="padding: 10px;">Subtotal</th>
                                <th style="padding: 10px; text-align: center;">Acciones</th>
                            </tr>
                        </thead>
                        <tbody id="pedido-mesa-body"></tbody>
                    </table>
                </div>

                <div style="background-color: var(--color-fondo); padding: 15px; border-radius: 8px; margin-top: 15px; border: 1px solid var(--color-borde);">
                    <p style="font-size: 1.2rem; font-weight: bold; margin: 0 0 12px 0; color: var(--color-primario-texto);">Total mesa: $<span id="total-mesa">0</span></p>
                    <div style="display: flex; flex-wrap: wrap; gap: 10px;">
                        <div style="flex: 1 1 160px;">
                            <label style="display: block; font-size: 0.85rem; margin-bottom: 4px; font-weight: 500; color: var(--color-texto-suave);">Método de Pago:</label>
                            <select id="select-metodo-mesa" style="width: 100%; padding: 9px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); box-sizing: border-box; outline: none;">
                                <option value="Efectivo">Efectivo</option>
                                <option value="Transferencia">Transferencia</option>
                                <option value="Datáfono">Datáfono</option>
                            </select>
                        </div>
                        <div style="flex: 1 1 160px;">
                            <label style="display: block; font-size: 0.85rem; margin-bottom: 4px; font-weight: 500; color: var(--color-texto-suave);">Monto Recibido:</label>
                            <input type="text" inputmode="numeric" autocomplete="off" id="input-monto-mesa" placeholder="0" style="width: 100%; padding: 9px; background: var(--color-superficie); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); box-sizing: border-box; outline: none;">
                        </div>
                    </div>
                    <p style="font-size: 1rem; font-weight: bold; margin: 12px 0 0 0; color: var(--color-exito);">Cambio (Vueltos): $<span id="cambio-mesa">0</span></p>
                </div>

                <div style="display: flex; flex-wrap: wrap; gap: 10px; margin-top: 15px;">
                    <button type="button" id="btn-cancelar-mesa" title="Solo para mesas abiertas por error (sin productos)" style="display: none; flex: 1 1 160px; padding: 12px; background-color: var(--color-superficie); color: var(--color-peligro); border: 1px solid var(--color-peligro); border-radius: 6px; font-weight: 600; cursor: pointer;">Cancelar mesa</button>
                    <button type="button" id="btn-listo-mesa" style="flex: 1 1 160px; padding: 12px; background-color: var(--color-superficie); color: var(--color-texto); border: 1px solid var(--color-borde-fuerte); border-radius: 6px; font-weight: 600; cursor: pointer;">Listo (guardar y cerrar)</button>
                    <button type="button" id="btn-pagar-mesa" style="flex: 1 1 160px; padding: 12px; background: var(--color-primario-boton); color: var(--color-texto-invertido); border: none; border-radius: 6px; font-weight: 600; cursor: pointer; box-shadow: var(--sombra-boton);">Generar Pago</button>
                </div>
            </div>
        </div>
    `;

                    let carrito = [];
                    // Venta enviada pero sin confirmación exitosa: { huella, clave }. Mientras el contenido de la
                    // venta no cambie se reutiliza la misma clave, así un reenvío nunca crea una venta duplicada.
                    let ventaPendiente = null;
                    let productosGlobal = [];
                    // let clientesGlobal = [];

                    // ===== MESAS (cuentas abiertas en el servidor) =====
                    // El carrito local es solo para venta de mostrador (POST api/Ventas). Cada mesa vive en el
                    // servidor: cada producto que se agrega en su apartado se guarda al instante y "Generar Pago"
                    // la cierra (POST api/cuentas-abiertas/{id}/generar-pago).
                    const URL_CUENTAS = `${API_BASE}/api/cuentas-abiertas`;
                    // Mesa cuyo apartado estaba abierto: tras F5 se vuelve a abrir
                    const CLAVE_MESA_ABIERTA = 'posCuentaActiva';
                    let cuentasAbiertas = [];
                    let idMesaEnPantalla = null;
                    // Pago de mesa enviado sin confirmación: { huella, clave } (misma idea que ventaPendiente)
                    let pagoPendiente = null;
                    // Un cambio de mesa a la vez: evita que dos clics rápidos en "+" se pisen
                    let operacionCuentaEnCurso = false;

                    function recordarMesaAbierta(id) {
                        try {
                            if (id) localStorage.setItem(CLAVE_MESA_ABIERTA, String(id));
                            else localStorage.removeItem(CLAVE_MESA_ABIERTA);
                        } catch { /* almacenamiento no disponible: solo no se recuerda tras F5 */ }
                    }

                    function mesaRecordada() {
                        try {
                            const id = parseInt(localStorage.getItem(CLAVE_MESA_ABIERTA), 10);
                            return id > 0 ? id : null;
                        } catch { return null; }
                    }

                    // "Mesa 3 - Familia Gómez" → 3 (mismas reglas que la API); etiquetas sin número → null
                    function numeroDeMesa(etiqueta) {
                        const m = /^\s*mesa\s*#?\s*([0-9]{1,6})(?![0-9])/i.exec(etiqueta || '');
                        return m ? parseInt(m[1], 10) : null;
                    }

                    // "Mesa 3 - Familia Gómez" → "Familia Gómez"
                    function nombreDeMesa(etiqueta) {
                        return numeroDeMesa(etiqueta) === null
                            ? ''
                            : (etiqueta || '').replace(/^\s*mesa\s*#?\s*[0-9]{1,6}\s*(-\s*)?/i, '').trim();
                    }

                    function renderizarDatalistProductos(listaProductos) {
                        const datalist = document.getElementById('lista-sugerencias-productos');
                        datalist.innerHTML = '';
                        listaProductos.forEach(p => {
                            datalist.innerHTML += `<option value="${escaparHTML(textoOpcionProducto(p))}">`;
                        });
                    }

                    // Producto que corresponde al texto del buscador: 1) sugerencia elegida tal cual, 2) nombre
                    // exacto, 3) el nombre MÁS LARGO al inicio ("Cono doble - $9.000" no selecciona "Cono")
                    function buscarProductoPorTexto(texto) {
                        const valorEscrito = (texto || '').trim();
                        const escritoMinuscula = valorEscrito.toLowerCase();
                        return productosGlobal.find(p => textoOpcionProducto(p) === valorEscrito) ||
                            productosGlobal.find(p => p.nombre.toLowerCase() === escritoMinuscula) ||
                            productosGlobal
                                .filter(p => p.nombre && valorEscrito.startsWith(p.nombre + ' - $'))
                                .sort((a, b) => b.nombre.length - a.nombre.length)[0] ||
                            null;
                    }

                    // Texto de cada sugerencia del buscador, con precio en formato de miles ($8.000)
                    function textoOpcionProducto(p) {
                        return `${p.nombre} - $${formatearMonto(p.precio)} (Stock: ${p.stock})`;
                    }

                    function cargarDatosPOS() {
                        const productos = fetch('https://la-micho-heladeria-backend.onrender.com/api/Productos')
                            .then(res => res.json())
                            .then(data => {
                                if (Array.isArray(data)) {
                                    productosGlobal = data;
                                    renderizarDatalistProductos(productosGlobal);
                                }
                            })
                            .catch(err => console.error('Error al recargar productos del POS:', err));

                        // [CLIENTES DESHABILITADO] El POS ya no descarga el listado de clientes.
                        // const clientes = fetch('https://la-micho-heladeria-backend.onrender.com/api/Clientes')
                            // .then(res => res.json())
                            // .then(data => {
                                // if (Array.isArray(data)) clientesGlobal = data;
                            // })
                            // .catch(err => console.error('Error al recargar clientes del POS:', err));

                        return productos; // [CLIENTES DESHABILITADO] antes: Promise.all([productos, clientes])
                    }

                    cargarDatosPOS();

                    setTimeout(() => {

                        if (miRender !== contadorRender) return; // Se dibujó otra sección: no enlazar dos veces
                        const btnAgregar = document.getElementById('btn-agregar-carrito');
                        const btnProcesar = document.getElementById('btn-procesar-venta');
                        const btnCancelarVenta = document.getElementById('btn-cancelar-venta');
                        // const btnBuscarCliente = document.getElementById('btn-buscar-cliente');
                        // const inputBusquedaCedula = document.getElementById('busqueda-cedula');
                        // const infoClienteContainer = document.getElementById('info-cliente-container');
                        // const textoClienteEncontrado = document.getElementById('texto-cliente-encontrado');
                        // const formNuevoClientePos = document.getElementById('form-nuevo-cliente-pos');
                        const clienteSeleccionadoIdInput = document.getElementById('cliente-seleccionado-id');
                        // const btnRegistrarRapido = document.getElementById('btn-registrar-rapido');
                        // const btnCambiarCliente = document.getElementById('btn-cambiar-cliente');

                        const inputBuscarProducto = document.getElementById('input-buscar-producto');
                        const productoSeleccionadoIdInput = document.getElementById('producto-seleccionado-id');
                        const inputMontoPago = document.getElementById('input-monto-pago');
                        const selectMetodoPago = document.getElementById('select-metodo-pago');
                        const spanCambio = document.getElementById('span-cambio');
                        const spanTotal = document.getElementById('span-total');

                        inputBuscarProducto.addEventListener('input', () => {
                            const productoEncontrado = buscarProductoPorTexto(inputBuscarProducto.value);
                            if (productoEncontrado) {
                                productoSeleccionadoIdInput.value = productoEncontrado.id;
                            } else {
                                productoSeleccionadoIdInput.value = '';
                            }
                        });

                        // ===== MESAS: cuadros + apartado con el pedido =====
                        const tableroMesas = document.getElementById('tablero-mesas');
                        const inputNumeroMesa = document.getElementById('input-numero-mesa');
                        const inputNombreMesa = document.getElementById('input-nombre-mesa');
                        const btnAbrirMesa = document.getElementById('btn-abrir-mesa');
                        const btnRecargarMesas = document.getElementById('btn-recargar-mesas');

                        const modalMesa = document.getElementById('modal-mesa');
                        const tituloModalMesa = document.getElementById('modal-mesa-titulo');
                        const nombreModalMesa = document.getElementById('modal-mesa-nombre');
                        const inputProductoMesa = document.getElementById('input-producto-mesa');
                        const productoMesaIdInput = document.getElementById('producto-mesa-id');
                        const inputCantidadMesa = document.getElementById('cantidad-producto-mesa');
                        const btnAgregarMesa = document.getElementById('btn-agregar-mesa');
                        const cuerpoPedidoMesa = document.getElementById('pedido-mesa-body');
                        const spanTotalMesa = document.getElementById('total-mesa');
                        const selectMetodoMesa = document.getElementById('select-metodo-mesa');
                        const inputMontoMesa = document.getElementById('input-monto-mesa');
                        const spanCambioMesa = document.getElementById('cambio-mesa');
                        const btnPagarMesa = document.getElementById('btn-pagar-mesa');
                        const btnListoMesa = document.getElementById('btn-listo-mesa');
                        const btnCerrarModalMesa = document.getElementById('btn-cerrar-modal-mesa');
                        const btnCancelarMesa = document.getElementById('btn-cancelar-mesa');

                        const mesaEnPantalla = () =>
                            idMesaEnPantalla ? cuentasAbiertas.find(c => c.id === idMesaEnPantalla) || null : null;

                        const tituloDeMesa = (cuenta) => {
                            const numero = numeroDeMesa(cuenta.etiqueta);
                            return numero !== null ? `Mesa ${numero}` : cuenta.etiqueta;
                        };

                        // Un cuadro por mesa abierta, ordenadas por número
                        function renderizarTablero() {
                            if (!cuentasAbiertas.length) {
                                tableroMesas.innerHTML = '<span style="color: var(--color-texto-suave);">No hay mesas abiertas. Escriba el número de mesa y pulse "Abrir mesa".</span>';
                                return;
                            }
                            const orden = (c) => numeroDeMesa(c.etiqueta) ?? Number.MAX_SAFE_INTEGER;
                            tableroMesas.innerHTML = [...cuentasAbiertas]
                                .sort((a, b) => orden(a) - orden(b) || a.id - b.id)
                                .map(c => {
                                    const unidades = (c.items || []).reduce((acc, i) => acc + i.cantidad, 0);
                                    const nombre = numeroDeMesa(c.etiqueta) !== null ? nombreDeMesa(c.etiqueta) : '';
                                    return `
                                <button type="button" class="tarjeta-mesa" data-id="${c.id}" title="Entrar a ${escaparHTML(c.etiqueta)}">
                                    <span class="tarjeta-mesa-numero">${escaparHTML(tituloDeMesa(c))}</span>
                                    <span class="tarjeta-mesa-nombre">${nombre ? escaparHTML(nombre) : '&nbsp;'}</span>
                                    <span class="tarjeta-mesa-detalle">${unidades} ${unidades === 1 ? 'producto' : 'productos'}</span>
                                    <span class="tarjeta-mesa-total">$${formatearMonto(c.total)}</span>
                                </button>`;
                                }).join('');
                        }

                        // Pedido de la mesa en pantalla (tabla, total y vueltos)
                        function renderizarApartado() {
                            const mesa = mesaEnPantalla();
                            if (!mesa) return;
                            tituloModalMesa.textContent = tituloDeMesa(mesa);
                            nombreModalMesa.textContent = nombreDeMesa(mesa.etiqueta) || (numeroDeMesa(mesa.etiqueta) !== null ? 'Sin nombre' : '');

                            const items = mesa.items || [];
                            if (!items.length) {
                                cuerpoPedidoMesa.innerHTML = '<tr><td colspan="5" style="padding: 15px; text-align: center; color: var(--color-texto-suave);">La mesa no tiene productos. Búsquelos arriba y pulse "Agregar".</td></tr>';
                            } else {
                                const estiloBoton = 'width: 24px; height: 26px; padding: 0; background: var(--color-secundario); color: var(--color-texto); border: 1px solid var(--color-borde); border-radius: 6px; cursor: pointer; font-weight: 700;';
                                cuerpoPedidoMesa.innerHTML = items.map(i => `
                    <tr style="border-bottom: 1px solid var(--color-borde);">
                        <td style="padding: 10px;">${escaparHTML(i.nombre)}</td>
                        <td style="padding: 10px; color: var(--color-exito);">$${formatearMonto(i.precioUnitario)}</td>
                        <td style="padding: 6px 4px; text-align: center; white-space: nowrap;">
                            <button type="button" class="btn-delta-mesa" data-id="${i.idProducto}" data-delta="-1" title="Quitar una unidad" style="${estiloBoton}">−</button>
                            <input type="number" class="input-cantidad-mesa" data-id="${i.idProducto}" value="${i.cantidad}" min="1" style="width: 42px; padding: 4px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 4px; color: var(--color-texto); text-align: center; outline: none;">
                            <button type="button" class="btn-delta-mesa" data-id="${i.idProducto}" data-delta="1" title="Agregar una unidad" style="${estiloBoton}">+</button>
                        </td>
                        <td style="padding: 10px; color: var(--color-primario-texto);">$${formatearMonto(i.subtotal)}</td>
                        <td style="padding: 10px; text-align: center;">
                            <button type="button" class="btn-quitar-mesa" data-id="${i.idProducto}" style="padding: 5px 10px; background-color: var(--color-peligro); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 500;">Quitar</button>
                        </td>
                    </tr>`).join('');
                            }
                            spanTotalMesa.textContent = formatearMonto(mesa.total);
                            // "Cancelar mesa" solo para mesas vacías (abiertas por error); con productos se cobra
                            btnCancelarMesa.style.display = items.length ? 'none' : '';
                            btnPagarMesa.style.display = items.length ? '' : 'none';
                            calcularCambioMesa();
                        }

                        function abrirApartado(id) {
                            if (idMesaEnPantalla !== id) {
                                inputMontoMesa.value = '';
                                selectMetodoMesa.value = 'Efectivo';
                                inputMontoMesa.placeholder = '0';
                            }
                            idMesaEnPantalla = id;
                            recordarMesaAbierta(id);
                            modalMesa.style.display = 'flex';
                            renderizarApartado();
                            setTimeout(() => inputProductoMesa.focus(), 50);
                        }

                        // "Listo" / ✕: solo se cierra la ventana; el pedido ya está guardado en el servidor
                        function cerrarApartado() {
                            if (btnPagarMesa.dataset.enviando === 'true') return;
                            idMesaEnPantalla = null;
                            recordarMesaAbierta(null);
                            modalMesa.style.display = 'none';
                            inputProductoMesa.value = '';
                            productoMesaIdInput.value = '';
                            inputCantidadMesa.value = '1';
                            renderizarTablero();
                        }

                        // Reemplaza (o agrega) una mesa con la versión que devolvió el servidor
                        function aplicarCuenta(cuenta) {
                            if (!cuenta || !cuenta.id) return;
                            const i = cuentasAbiertas.findIndex(c => c.id === cuenta.id);
                            if (cuenta.estado && cuenta.estado !== 'abierta') {
                                if (i >= 0) cuentasAbiertas.splice(i, 1);
                            } else if (i >= 0) {
                                cuentasAbiertas[i] = cuenta;
                            } else {
                                cuentasAbiertas.push(cuenta);
                            }
                            renderizarTablero();
                            if (cuenta.id === idMesaEnPantalla) renderizarApartado();
                        }

                        function cargarMesas({ reabrirRecordada = false } = {}) {
                            return fetch(URL_CUENTAS)
                                .then(leerRespuesta)
                                .then(respuesta => {
                                    if (!respuesta.ok || !Array.isArray(respuesta.datos)) {
                                        throw new Error(mensajeDe(respuesta, 'Respuesta inválida'));
                                    }
                                    cuentasAbiertas = respuesta.datos;
                                    renderizarTablero();

                                    if (reabrirRecordada) {
                                        const recordada = mesaRecordada();
                                        if (recordada && cuentasAbiertas.some(c => c.id === recordada)) abrirApartado(recordada);
                                        else recordarMesaAbierta(null);
                                    } else if (idMesaEnPantalla) {
                                        if (cuentasAbiertas.some(c => c.id === idMesaEnPantalla)) {
                                            renderizarApartado();
                                        } else {
                                            // Se cobró o cerró desde otra caja
                                            cerrarApartado();
                                            alert('Esta mesa ya fue cerrada desde otra caja.');
                                        }
                                    }
                                })
                                .catch(err => {
                                    console.error('Error al cargar las mesas:', err);
                                    if (!cuentasAbiertas.length) {
                                        tableroMesas.innerHTML = '<span style="color: var(--color-peligro);">No se pudieron cargar las mesas. Pulse ↻ para reintentar.</span>';
                                    }
                                });
                        }

                        // POST/PUT/DELETE sobre la mesa; el servidor responde la mesa actualizada
                        async function operarCuenta(ruta, metodo, cuerpo) {
                            if (operacionCuentaEnCurso) return false;
                            operacionCuentaEnCurso = true;
                            try {
                                const res = await fetch(`${URL_CUENTAS}/${ruta}`, {
                                    method: metodo,
                                    headers: cuerpo ? { 'Content-Type': 'application/json' } : {},
                                    body: cuerpo ? JSON.stringify(cuerpo) : undefined
                                });
                                const respuesta = await leerRespuesta(res);
                                if (!respuesta.ok) {
                                    alert(mensajeDe(respuesta, 'No se pudo actualizar la mesa.'));
                                    if (res.status === 409 || res.status === 404) cargarMesas(); // cerrada en otra caja
                                    return false;
                                }
                                aplicarCuenta(respuesta.datos);
                                return true;
                            } catch (err) {
                                console.error('Error al actualizar la mesa:', err);
                                alert('No se pudo contactar al servidor. Revise el pedido antes de reintentar.');
                                cargarMesas();
                                return false;
                            } finally {
                                operacionCuentaEnCurso = false;
                            }
                        }

                        // Abrir mesa: si ese número ya está abierto se entra a ella; si no, se crea y se entra
                        function abrirMesa() {
                            const numero = parseInt(inputNumeroMesa.value, 10);
                            if (!(numero > 0)) {
                                alert('Escriba el número de mesa.');
                                inputNumeroMesa.focus();
                                return;
                            }
                            const nombre = inputNombreMesa.value.trim();
                            const limpiar = () => { inputNumeroMesa.value = ''; inputNombreMesa.value = ''; };

                            const existente = cuentasAbiertas.find(c => numeroDeMesa(c.etiqueta) === numero);
                            if (existente) {
                                limpiar();
                                abrirApartado(existente.id);
                                return;
                            }

                            const liberar = bloquearEnvio(btnAbrirMesa, btnAbrirMesa, 'Abriendo...');
                            if (!liberar) return;

                            fetch(URL_CUENTAS, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ numeroMesa: numero, nombre: nombre || null, idUsuario: usuarioActual.idUsuario ?? null })
                            })
                                .then(async res => ({ ...(await leerRespuesta(res)), status: res.status }))
                                .then(async respuesta => {
                                    if (!respuesta.ok) {
                                        // 409: otra caja la abrió hace un momento → se entra a esa misma mesa
                                        if (respuesta.status === 409) {
                                            await cargarMesas();
                                            const yaAbierta = cuentasAbiertas.find(c => numeroDeMesa(c.etiqueta) === numero);
                                            if (yaAbierta) {
                                                limpiar();
                                                abrirApartado(yaAbierta.id);
                                                return;
                                            }
                                        }
                                        alert(mensajeDe(respuesta, 'No se pudo abrir la mesa.'));
                                        return;
                                    }
                                    limpiar();
                                    aplicarCuenta(respuesta.datos);
                                    abrirApartado(respuesta.datos.id);
                                })
                                .catch(err => {
                                    console.error('Error al abrir la mesa:', err);
                                    alert('No se pudo contactar al servidor. Pulse ↻ para ver si la mesa se abrió antes de reintentar.');
                                })
                                .finally(liberar);
                        }

                        btnAbrirMesa.addEventListener('click', abrirMesa);
                        [inputNumeroMesa, inputNombreMesa].forEach(campo => campo.addEventListener('keydown', (e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                abrirMesa();
                            }
                        }));
                        btnRecargarMesas.addEventListener('click', () => cargarMesas());

                        tableroMesas.addEventListener('click', (e) => {
                            const tarjeta = e.target.closest('.tarjeta-mesa');
                            if (tarjeta) abrirApartado(parseInt(tarjeta.dataset.id, 10));
                        });

                        btnListoMesa.addEventListener('click', cerrarApartado);
                        btnCerrarModalMesa.addEventListener('click', cerrarApartado);
                        document.addEventListener('keydown', function cerrarConEscape(e) {
                            if (!document.body.contains(modalMesa)) {
                                document.removeEventListener('keydown', cerrarConEscape); // se cambió de sección
                                return;
                            }
                            if (e.key === 'Escape' && modalMesa.style.display !== 'none') cerrarApartado();
                        });

                        // --- Agregar productos a la mesa ---
                        inputProductoMesa.addEventListener('input', () => {
                            const producto = buscarProductoPorTexto(inputProductoMesa.value);
                            productoMesaIdInput.value = producto ? producto.id : '';
                        });

                        function agregarProductoMesa() {
                            const mesa = mesaEnPantalla();
                            if (!mesa) return;
                            const idProducto = parseInt(productoMesaIdInput.value, 10);
                            const cantidad = parseInt(inputCantidadMesa.value, 10);
                            if (!idProducto) {
                                alert('Seleccione o escriba un producto válido de la lista.');
                                inputProductoMesa.focus();
                                return;
                            }
                            if (isNaN(cantidad) || cantidad <= 0) {
                                alert('La cantidad debe ser mayor a 0.');
                                return;
                            }
                            const producto = productosGlobal.find(p => p.id === idProducto);
                            const yaEnMesa = ((mesa.items || []).find(i => i.idProducto === idProducto) || {}).cantidad || 0;
                            if (producto && producto.stock < yaEnMesa + cantidad) {
                                alert(`Stock insuficiente. Stock disponible: ${producto.stock}${yaEnMesa ? ` (ya hay ${yaEnMesa} en la mesa)` : ''}`);
                                return;
                            }
                            operarCuenta(`${mesa.id}/items`, 'POST', { idProducto, cantidad }).then(ok => {
                                if (!ok) return;
                                inputProductoMesa.value = '';
                                productoMesaIdInput.value = '';
                                inputCantidadMesa.value = '1';
                                inputProductoMesa.focus();
                            });
                        }

                        btnAgregarMesa.addEventListener('click', agregarProductoMesa);
                        [inputProductoMesa, inputCantidadMesa].forEach(campo => campo.addEventListener('keydown', (e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                agregarProductoMesa();
                            }
                        }));

                        // --- Modificar el pedido: +1 / −1, cantidad exacta y quitar ---
                        cuerpoPedidoMesa.addEventListener('click', (e) => {
                            const mesa = mesaEnPantalla();
                            const boton = e.target.closest('.btn-delta-mesa, .btn-quitar-mesa');
                            if (!mesa || !boton) return;
                            const idProducto = parseInt(boton.dataset.id, 10);

                            if (boton.classList.contains('btn-quitar-mesa')) {
                                operarCuenta(`${mesa.id}/items/${idProducto}`, 'DELETE');
                                return;
                            }
                            const delta = parseInt(boton.dataset.delta, 10);
                            const linea = (mesa.items || []).find(i => i.idProducto === idProducto);
                            const producto = productosGlobal.find(p => p.id === idProducto);
                            if (delta > 0 && linea && producto && producto.stock < linea.cantidad + delta) {
                                alert(`Stock insuficiente. Stock disponible: ${producto.stock}`);
                                return;
                            }
                            // Si llega a 0 el servidor quita la línea
                            operarCuenta(`${mesa.id}/items/${idProducto}`, 'PUT', { delta });
                        });

                        cuerpoPedidoMesa.addEventListener('change', (e) => {
                            const input = e.target.closest('.input-cantidad-mesa');
                            const mesa = mesaEnPantalla();
                            if (!input || !mesa) return;
                            const idProducto = parseInt(input.dataset.id, 10);
                            const linea = (mesa.items || []).find(i => i.idProducto === idProducto);
                            const nuevaCantidad = parseInt(input.value, 10);
                            const producto = productosGlobal.find(p => p.id === idProducto);
                            if (isNaN(nuevaCantidad) || nuevaCantidad <= 0) {
                                alert('La cantidad debe ser al menos 1. Use "Quitar" para sacar el producto.');
                                input.value = linea ? linea.cantidad : 1;
                                return;
                            }
                            if (producto && producto.stock < nuevaCantidad) {
                                alert(`Stock insuficiente. Stock disponible: ${producto.stock}`);
                                input.value = linea ? linea.cantidad : 1;
                                return;
                            }
                            operarCuenta(`${mesa.id}/items/${idProducto}`, 'PUT', { cantidad: nuevaCantidad });
                        });

                        // --- Pago de la mesa ---
                        // Con Transferencia o Datáfono, monto vacío = pago exacto
                        function montoRecibidoMesa(total) {
                            if (selectMetodoMesa.value !== 'Efectivo' && inputMontoMesa.value.trim() === '') return total;
                            return desformatearMonto(inputMontoMesa.value);
                        }

                        function calcularCambioMesa() {
                            const mesa = mesaEnPantalla();
                            const total = mesa ? Number(mesa.total) || 0 : 0;
                            const cambio = montoRecibidoMesa(total) - total;
                            spanCambioMesa.textContent = cambio >= 0 ? formatearMonto(cambio) : '0';
                        }

                        selectMetodoMesa.addEventListener('change', () => {
                            inputMontoMesa.placeholder = selectMetodoMesa.value === 'Efectivo' ? '0' : 'Vacío = pago exacto';
                            calcularCambioMesa();
                        });

                        // Puntos de miles mientras se escribe (50.000)
                        inputMontoMesa.addEventListener('input', () => {
                            const digitos = inputMontoMesa.value.replace(/\D/g, '');
                            inputMontoMesa.value = digitos ? formatearMonto(Number(digitos)) : '';
                            calcularCambioMesa();
                        });

                        // Venta definitiva + descuento de stock + cierre de la mesa, en una transacción del servidor
                        function generarPagoMesa() {
                            const mesa = mesaEnPantalla();
                            if (!mesa || btnPagarMesa.dataset.enviando === 'true') return;
                            if (!mesa.items || mesa.items.length === 0) {
                                alert('La mesa no tiene productos para cobrar.');
                                return;
                            }

                            const totalMesa = Number(mesa.total) || 0;
                            const montoPagado = montoRecibidoMesa(totalMesa);
                            const metodoSeleccionado = selectMetodoMesa.value;
                            if (montoPagado < totalMesa) {
                                alert('El monto recibido es menor al total de la mesa.');
                                inputMontoMesa.focus();
                                return;
                            }
                            const cambio = montoPagado - totalMesa;

                            // Misma clave mientras sea el mismo cobro (mesa + método): un reintento tras un fallo
                            // de red devuelve la venta ya creada en lugar de cobrar dos veces.
                            const huella = `${mesa.id}|${metodoSeleccionado}`;
                            if (!pagoPendiente || pagoPendiente.huella !== huella) {
                                pagoPendiente = { huella, clave: generarUUID() };
                            }

                            const liberarPago = bloquearEnvio(btnPagarMesa, btnPagarMesa, 'Generando pago...');
                            if (!liberarPago) return;
                            btnListoMesa.disabled = true;
                            btnCerrarModalMesa.disabled = true;

                            fetchConReintentos(`${URL_CUENTAS}/${mesa.id}/generar-pago`, {
                                method: 'POST',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'X-Idempotency-Key': pagoPendiente.clave
                                },
                                body: JSON.stringify({ metodoPago: metodoSeleccionado, claveIdempotencia: pagoPendiente.clave })
                            })
                                .then(async res => ({ ...(await leerRespuesta(res)), status: res.status, repetida: res.headers.get('Idempotent-Replayed') === 'true' }))
                                .then(respuesta => {
                                    const { ok, status, datos, repetida } = respuesta;
                                    if (!ok) {
                                        if (status === 422) pagoPendiente = null;
                                        alert('Error al generar el pago: ' + mensajeDe(respuesta));
                                        if (status === 409 || status === 404) cargarMesas();
                                        return;
                                    }

                                    pagoPendiente = null;
                                    if (datos && Array.isArray(datos.productosActualizados)) {
                                        datos.productosActualizados.forEach(({ id, stock }) => {
                                            const prod = productosGlobal.find(p => p.id === id);
                                            if (prod) prod.stock = stock;
                                        });
                                        renderizarDatalistProductos(productosGlobal);
                                    }

                                    // La mesa quedó cerrada: sale del tablero y se cierra el apartado
                                    cuentasAbiertas = cuentasAbiertas.filter(c => c.id !== mesa.id);
                                    liberarPago();
                                    btnListoMesa.disabled = false;
                                    btnCerrarModalMesa.disabled = false;
                                    cerrarApartado();

                                    const venta = datos && datos.data;
                                    const lineas = venta && Array.isArray(venta.detalleVenta)
                                        ? venta.detalleVenta.map(d => `  ${d.cantidad} x ${(d.idProductoNavigation && d.idProductoNavigation.nombre) || 'Producto ' + d.idProducto} = $${formatearMonto(d.precioUnitario * d.cantidad)}`).join('\n')
                                        : '';
                                    const avisoRepetida = repetida ? '\n(Este pago ya se había registrado: no se duplicó.)' : '';
                                    alert(`¡Pago generado con éxito!\n${mesa.etiqueta}\nFactura #${venta ? venta.id : '-'}\n${lineas}\nTotal: $${formatearMonto(venta ? venta.valorTotal : totalMesa)}\nMétodo: ${metodoSeleccionado}\nCambio a devolver: $${formatearMonto(cambio)}${avisoRepetida}`);
                                    cargarDatosPOS();
                                    cargarMesas();
                                })
                                .catch(error => {
                                    console.error('Error en generar pago:', error);
                                    alert('No se pudo confirmar el pago por un problema de conexión.\nPulse "Generar Pago" de nuevo sin cambiar el método: se reenviará con la misma clave y, si ya se había guardado, no se duplicará.');
                                })
                                .finally(() => {
                                    liberarPago();
                                    btnListoMesa.disabled = false;
                                    btnCerrarModalMesa.disabled = false;
                                });
                        }

                        btnPagarMesa.addEventListener('click', generarPagoMesa);

                        // Mesa abierta por error: se cancela (queda "cancelada" en la BD, sin venta)
                        btnCancelarMesa.addEventListener('click', () => {
                            const mesa = mesaEnPantalla();
                            if (!mesa || btnCancelarMesa.dataset.enviando === 'true') return;
                            if ((mesa.items || []).length) {
                                alert('La mesa tiene productos: quítelos antes de cancelarla o genere el pago.');
                                return;
                            }
                            if (!confirm(`¿Cancelar ${tituloDeMesa(mesa)}${nombreDeMesa(mesa.etiqueta) ? ' - ' + nombreDeMesa(mesa.etiqueta) : ''}? No se registrará ninguna venta.`)) return;

                            const liberar = bloquearEnvio(btnCancelarMesa, btnCancelarMesa, 'Cancelando...');
                            if (!liberar) return;
                            operarCuenta(`${mesa.id}/cancelar`, 'POST').then(ok => {
                                liberar();
                                // aplicarCuenta ya la sacó del tablero (estado "cancelada"); se cierra el apartado
                                if (ok) cerrarApartado();
                            });
                        });

                        // Cada 20 s se refrescan los cuadros (mesas abiertas o cobradas desde otra caja).
                        // Con el apartado abierto no se refresca para no pisar lo que se está digitando.
                        const intervaloMesas = setInterval(() => {
                            if (miRender !== contadorRender || !document.body.contains(tableroMesas)) {
                                clearInterval(intervaloMesas);
                                return;
                            }
                            if (!idMesaEnPantalla && !operacionCuentaEnCurso && document.visibilityState === 'visible') {
                                cargarMesas();
                            }
                        }, 20000);

                        // Monto recibido. Con Transferencia o Datáfono el pago es exacto: si el campo está vacío
                        // se toma el total (no hay vueltos). En Efectivo siempre hay que escribirlo.
                        function montoRecibido(total) {
                            if (selectMetodoPago.value !== 'Efectivo' && inputMontoPago.value.trim() === '') return total;
                            return desformatearMonto(inputMontoPago.value);
                        }

                        selectMetodoPago.addEventListener('change', () => {
                            inputMontoPago.placeholder = selectMetodoPago.value === 'Efectivo' ? '0' : 'Vacío = pago exacto';
                            calcularCambio();
                        });

                        function calcularCambio() {
                            const totalGeneral = carrito.reduce((acc, item) => acc + (item.precioUnitario * item.cantidad), 0);
                            const montoPagado = montoRecibido(totalGeneral);
                            const cambio = montoPagado - totalGeneral;
                            spanCambio.textContent = cambio >= 0 ? formatearMonto(cambio) : '0';
                        }

                        // Mientras el cajero escribe, el campo se muestra con puntos de miles (50.000)
                        // y el cursor se mantiene detrás del mismo dígito.
                        inputMontoPago.addEventListener('input', () => {
                            const cursor = inputMontoPago.selectionStart ?? inputMontoPago.value.length;
                            const digitosAntesCursor = inputMontoPago.value.slice(0, cursor).replace(/\D/g, '').length;
                            const digitos = inputMontoPago.value.replace(/\D/g, '');
                            inputMontoPago.value = digitos ? formatearMonto(Number(digitos)) : '';

                            let nuevaPos = 0;
                            for (let vistos = 0; nuevaPos < inputMontoPago.value.length && vistos < digitosAntesCursor; nuevaPos++) {
                                if (/\d/.test(inputMontoPago.value[nuevaPos])) vistos++;
                            }
                            inputMontoPago.setSelectionRange(nuevaPos, nuevaPos);

                            calcularCambio();
                        });

                        // [CLIENTES DESHABILITADO] Búsqueda, cambio y registro rápido de clientes en el POS.
                        // Las ventas se envían sin idCliente y el backend las asigna al cliente genérico "Consumidor Final".
                        // btnBuscarCliente.addEventListener('click', () => {
                            // const cedulaBuscada = inputBusquedaCedula.value.trim();
                            // if (!cedulaBuscada) {
                                // alert('Por favor ingrese un número de cédula para buscar.');
                                // return;
                            // }

                            // const clienteEncontrado = clientesGlobal.find(c => c.cedula === cedulaBuscada);

                            // if (clienteEncontrado) {
                                // clienteSeleccionadoIdInput.value = clienteEncontrado.id;
                                // textoClienteEncontrado.textContent = `✔ Cliente: ${clienteEncontrado.nombre} (Cédula: ${clienteEncontrado.cedula})`;
                                // infoClienteContainer.style.display = 'block';
                                // formNuevoClientePos.style.display = 'none';
                                // inputBusquedaCedula.disabled = true;
                                // btnBuscarCliente.disabled = true;
                            // } else {
                                // clienteSeleccionadoIdInput.value = '';
                                // infoClienteContainer.style.display = 'none';
                                // formNuevoClientePos.style.display = 'block';
                                // alert('Cliente no encontrado. Puede registrarlo abajo de forma rápida o continuar sin cliente.');
                            // }
                        // });

                        // btnCambiarCliente.addEventListener('click', () => {
                            // clienteSeleccionadoIdInput.value = '';
                            // infoClienteContainer.style.display = 'none';
                            // inputBusquedaCedula.value = '';
                            // inputBusquedaCedula.disabled = false;
                            // btnBuscarCliente.disabled = false;
                        // });

                        // btnRegistrarRapido.addEventListener('click', () => {
                            // const nombre = document.getElementById('pos-nuevo-nombre').value.trim();
                            // const cedula = inputBusquedaCedula.value.trim();
                            // const telefono = document.getElementById('pos-nuevo-telefono').value.trim();
                            // const email = document.getElementById('pos-nuevo-email').value.trim();
                            // const direccion = document.getElementById('pos-nuevo-direccion').value.trim();

                            // if (!nombre || !cedula || !telefono || !direccion) {
                                // alert('Por favor complete todos los campos para el registro del cliente.');
                                // return;
                            // }

                            // const nuevoCliente = { nombre, cedula, telefono, email, direccion };

                            // const liberar = bloquearEnvio(btnRegistrarRapido, btnRegistrarRapido, 'Registrando...');
                            // if (!liberar) return;

                            // fetch('https://la-micho-heladeria-backend.onrender.com/api/Clientes', {
                                // method: 'POST',
                                // headers: { 'Content-Type': 'application/json' },
                                // body: JSON.stringify(nuevoCliente)
                            // })
                                // .then(async res => ({ ...(await leerRespuesta(res)), status: res.status }))
                                // .then(respuesta => {
                                    // const { ok, status, datos } = respuesta;
                                    // // 409 con "data": la cédula ya estaba registrada; se usa ese cliente
                                    // const yaExistia = status === 409 && datos && datos.data && datos.data.id;
                                    // if (!ok && !yaExistia) {
                                        // throw new Error(mensajeDe(respuesta, 'Error al registrar el cliente.'));
                                    // }

                                    // const cliente = datos && datos.data;
                                    // if (cliente && cliente.id && !clientesGlobal.some(c => c.id === cliente.id)) {
                                        // clientesGlobal.push(cliente);
                                    // }

                                    // // Limpiar los campos del registro rápido
                                    // ['pos-nuevo-nombre', 'pos-nuevo-telefono', 'pos-nuevo-email', 'pos-nuevo-direccion']
                                        // .forEach(idCampo => { document.getElementById(idCampo).value = ''; });
                                    // formNuevoClientePos.style.display = 'none';
                                    // if (cliente && cliente.id) {
                                        // clienteSeleccionadoIdInput.value = cliente.id;
                                        // textoClienteEncontrado.textContent = `✔ Cliente ${yaExistia || (datos && datos.yaExistia) ? 'Existente' : 'Registrado'} y Seleccionado: ${cliente.nombre} (Cédula: ${cliente.cedula})`;
                                        // infoClienteContainer.style.display = 'block';
                                        // inputBusquedaCedula.disabled = true;
                                        // btnBuscarCliente.disabled = true;
                                    // }
                                    // const yaRegistrado = yaExistia || (datos && datos.yaExistia);
                                    // alert(yaRegistrado ? `${datos.mensaje}\nSe seleccionó ese cliente para la venta.` : '¡Creado con éxito!');
                                // })
                                // .catch(err => {
                                    // console.error('Error:', err);
                                    // alert('No se pudo registrar el cliente: ' + err.message);
                                // })
                                // .finally(liberar);
                        // });

                        btnAgregar.addEventListener('click', () => {
                            const prodId = parseInt(productoSeleccionadoIdInput.value);
                            const cantidad = parseInt(document.getElementById('cantidad-producto').value);

                            if (!prodId) {
                                alert('Por favor seleccione o escriba un producto válido de la lista.');
                                return;
                            }
                            if (isNaN(cantidad) || cantidad <= 0) {
                                alert('La cantidad debe ser mayor a 0.');
                                return;
                            }

                            const productoInfo = productosGlobal.find(p => p.id === prodId);
                            if (!productoInfo) return;

                            if (productoInfo.stock < cantidad) {
                                alert(`Stock insuficiente. Stock disponible: ${productoInfo.stock}`);
                                return;
                            }

                            const itemExistente = carrito.find(item => item.idProducto === prodId);
                            if (itemExistente) {
                                if (productoInfo.stock < (itemExistente.cantidad + cantidad)) {
                                    alert('No hay suficiente stock para agregar más unidades.');
                                    return;
                                }
                                itemExistente.cantidad += cantidad;
                            } else {
                                carrito.push({
                                    idProducto: prodId,
                                    nombre: productoInfo.nombre,
                                    precioUnitario: productoInfo.precio,
                                    cantidad: cantidad
                                });
                            }

                            actualizarCarritoUI();

                            document.getElementById('cantidad-producto').value = '1';
                            inputBuscarProducto.value = '';
                            productoSeleccionadoIdInput.value = '';
                        });

                        function actualizarCarritoUI() {
                            const tbody = document.getElementById('carrito-body');
                            tbody.innerHTML = '';
                            const items = carrito;

                            if (items.length === 0) {
                                tbody.innerHTML = '<tr><td colspan="5" style="padding: 15px; text-align: center; color: var(--color-texto-suave);">No hay productos en el carrito.</td></tr>';
                                spanTotal.textContent = '0';
                                spanCambio.textContent = '0';
                                return;
                            }

                            const estiloBotonCantidad = 'width: 24px; height: 26px; padding: 0; background: var(--color-secundario); color: var(--color-texto); border: 1px solid var(--color-borde); border-radius: 6px; cursor: pointer; font-weight: 700;';
                            let totalGeneral = 0;
                            let filas = '';
                            items.forEach(item => {
                                const subtotal = item.precioUnitario * item.cantidad;
                                totalGeneral += subtotal;
                                filas += `
                    <tr style="border-bottom: 1px solid var(--color-borde);">
                        <td style="padding: 10px;">${escaparHTML(item.nombre)}</td>
                        <td style="padding: 10px; color: var(--color-exito);">$${formatearMonto(item.precioUnitario)}</td>
                        <td style="padding: 6px 4px; text-align: center; white-space: nowrap;">
                            <button type="button" class="btn-cantidad-delta" data-id="${item.idProducto}" data-delta="-1" title="Quitar una unidad" style="${estiloBotonCantidad}">−</button>
                            <input type="number" class="input-cambiar-cantidad" data-id="${item.idProducto}" value="${item.cantidad}" min="1" style="width: 42px; padding: 4px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 4px; color: var(--color-texto); text-align: center; outline: none;">
                            <button type="button" class="btn-cantidad-delta" data-id="${item.idProducto}" data-delta="1" title="Agregar una unidad" style="${estiloBotonCantidad}">+</button>
                        </td>
                        <td style="padding: 10px; color: var(--color-primario-texto);">$${formatearMonto(subtotal)}</td>
                        <td style="padding: 10px; text-align: center;">
                            <button type="button" class="btn-eliminar-item" data-id="${item.idProducto}" style="padding: 5px 10px; background-color: var(--color-peligro); color: var(--color-texto-invertido); border: none; border-radius: 6px; cursor: pointer; font-weight: 500;">Quitar</button>
                        </td>
                    </tr>
                `;
                            });
                            tbody.innerHTML = filas;

                            spanTotal.textContent = formatearMonto(totalGeneral);
                            calcularCambio();

                            // Fija la cantidad de un producto (0 = quitarlo)
                            function fijarCantidad(idProducto, nuevaCantidad) {
                                const linea = carrito.find(i => i.idProducto === idProducto);
                                if (!linea) return;
                                if (nuevaCantidad <= 0) carrito = carrito.filter(i => i.idProducto !== idProducto);
                                else linea.cantidad = nuevaCantidad;
                                actualizarCarritoUI();
                            }

                            tbody.querySelectorAll('.input-cambiar-cantidad').forEach(input => {
                                input.addEventListener('change', (e) => {
                                    const idProducto = parseInt(e.target.dataset.id, 10);
                                    const actual = items.find(i => i.idProducto === idProducto);
                                    const nuevaCantidad = parseInt(e.target.value, 10);
                                    const productoInfo = productosGlobal.find(p => p.id === idProducto);

                                    if (nuevaCantidad <= 0 || isNaN(nuevaCantidad)) {
                                        alert('La cantidad debe ser al menos 1. Use "Quitar" para sacar el producto.');
                                        e.target.value = actual ? actual.cantidad : 1;
                                        return;
                                    }
                                    if (productoInfo && productoInfo.stock < nuevaCantidad) {
                                        alert(`Stock insuficiente. Stock disponible: ${productoInfo.stock}`);
                                        e.target.value = actual ? actual.cantidad : 1;
                                        return;
                                    }
                                    fijarCantidad(idProducto, nuevaCantidad);
                                });
                            });

                            tbody.querySelectorAll('.btn-cantidad-delta').forEach(btn => {
                                btn.addEventListener('click', () => {
                                    const idProducto = parseInt(btn.dataset.id, 10);
                                    const delta = parseInt(btn.dataset.delta, 10);
                                    const actual = items.find(i => i.idProducto === idProducto);
                                    if (!actual) return;
                                    const productoInfo = productosGlobal.find(p => p.id === idProducto);
                                    if (delta > 0 && productoInfo && productoInfo.stock < actual.cantidad + delta) {
                                        alert(`Stock insuficiente. Stock disponible: ${productoInfo.stock}`);
                                        return;
                                    }
                                    fijarCantidad(idProducto, actual.cantidad + delta);
                                });
                            });

                            tbody.querySelectorAll('.btn-eliminar-item').forEach(btn => {
                                btn.addEventListener('click', () => fijarCantidad(parseInt(btn.dataset.id, 10), 0));
                            });
                        }

                        btnCancelarVenta.addEventListener('click', () => {
                            if (carrito.length === 0 && !clienteSeleccionadoIdInput.value) {
                                alert('No hay una venta en proceso para cancelar.');
                                return;
                            }

                            if (confirm('¿Estás seguro de que deseas cancelar el proceso de venta actual? Se perderán los datos ingresados.')) {
                                carrito = [];
                                actualizarCarritoUI();

                                clienteSeleccionadoIdInput.value = '';
                                // [CLIENTES DESHABILITADO] Ya no hay buscador de clientes en el POS:
                                // infoClienteContainer.style.display = 'none';
                                // formNuevoClientePos.style.display = 'none';
                                // inputBusquedaCedula.value = '';
                                // inputBusquedaCedula.disabled = false;
                                // btnBuscarCliente.disabled = false;

                                inputBuscarProducto.value = '';
                                productoSeleccionadoIdInput.value = '';
                                document.getElementById('cantidad-producto').value = '1';
                                inputMontoPago.value = '';
                                spanCambio.textContent = '0';

                                alert('Venta cancelada con éxito.');
                            }
                        });

                        btnProcesar.addEventListener('click', () => {
                            // Un pago en curso ignora cualquier clic adicional (antes de cualquier otra validación)
                            if (btnProcesar.dataset.enviando === 'true') return;

                            const clienteIdRaw = clienteSeleccionadoIdInput.value.trim();
                            const clienteId = clienteIdRaw ? parseInt(clienteIdRaw) : null;

                            if (carrito.length === 0) {
                                alert('El carrito de compras está vacío.');
                                return;
                            }

                            const totalGeneral = carrito.reduce((acc, item) => acc + (item.precioUnitario * item.cantidad), 0);
                            const montoPagado = montoRecibido(totalGeneral);
                            const metodoSeleccionado = selectMetodoPago.value;

                            if (montoPagado < totalGeneral) {
                                alert('El monto pagado es menor al total de la venta.');
                                return;
                            }

                            const cambio = montoPagado - totalGeneral;

                            const ventaData = {
                                idCliente: clienteId,
                                metodoPago: metodoSeleccionado,
                                detalleVenta: carrito.map(item => ({
                                    idProducto: item.idProducto,
                                    cantidad: item.cantidad
                                }))
                            };

                            // Clave de idempotencia: UUID nuevo por cada venta distinta. Si esta misma venta ya se
                            // envió y no se confirmó (fallo de red), se reutiliza su clave para no duplicarla.
                            const cuerpoVenta = JSON.stringify(ventaData);
                            if (!ventaPendiente || ventaPendiente.huella !== cuerpoVenta) {
                                ventaPendiente = { huella: cuerpoVenta, clave: generarUUID() };
                            }

                            // Bloqueo inmediato contra doble clic / doble cobro mientras Render responde.
                            // Aun si llegara un segundo envío, la clave de idempotencia evita duplicar la venta.
                            const liberarPago = bloquearEnvio(btnProcesar, btnProcesar, 'Procesando pago...');
                            if (!liberarPago) return;

                            fetchConReintentos('https://la-micho-heladeria-backend.onrender.com/api/Ventas', {
                                method: 'POST',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'X-Idempotency-Key': ventaPendiente.clave
                                },
                                body: cuerpoVenta
                            })
                                .then(async res => ({ ...(await leerRespuesta(res)), status: res.status, repetida: res.headers.get('Idempotent-Replayed') === 'true' }))
                                .then(async ({ ok, status, texto, datos, repetida }) => {
                                    if (!ok) {
                                        // 422: la clave ya se usó con otros datos; la próxima vez se genera una nueva
                                        if (status === 422) ventaPendiente = null;
                                        alert('Error al procesar la venta: ' + ((datos && datos.mensaje) || texto));
                                        return;
                                    }

                                    // Venta confirmada: la siguiente venta usará una clave nueva
                                    ventaPendiente = null;

                                    // Stock ya descontado que devuelve el backend: se aplica al instante
                                    if (datos && Array.isArray(datos.productosActualizados)) {
                                        datos.productosActualizados.forEach(({ id, stock }) => {
                                            const prod = productosGlobal.find(p => p.id === id);
                                            if (prod) prod.stock = stock;
                                        });
                                        renderizarDatalistProductos(productosGlobal);
                                    }

                                    carrito = [];
                                    inputMontoPago.value = '';
                                    actualizarCarritoUI();
                                    clienteSeleccionadoIdInput.value = '';
                                    // [CLIENTES DESHABILITADO] Ya no hay buscador de clientes en el POS:
                                    // infoClienteContainer.style.display = 'none';
                                    // formNuevoClientePos.style.display = 'none';
                                    // inputBusquedaCedula.value = '';
                                    // inputBusquedaCedula.disabled = false;
                                    // btnBuscarCliente.disabled = false;

                                    // Confirmación inmediata: el stock ya quedó aplicado con productosActualizados.
                                    // Antes se esperaba recargar TODOS los productos y clientes antes de avisar
                                    // (dos listados completos más contra Render/Supabase); ahora se refrescan
                                    // en segundo plano, después del aviso.
                                    liberarPago();
                                    const avisoRepetida = repetida ? '\n(Esta venta ya se había registrado: no se duplicó.)' : '';
                                    alert(`¡Venta procesada con éxito!\nMétodo: ${metodoSeleccionado}\nCambio a devolver: $${formatearMonto(cambio)}${avisoRepetida}`);
                                    cargarDatosPOS();
                                })
                                .catch(error => {
                                    console.error('Error en POST Venta:', error);
                                    alert('No se pudo confirmar la venta por un problema de conexión.\nPresione "Procesar" de nuevo sin cambiar el carrito: se reenviará con la misma clave y, si ya se había guardado, no se duplicará.');
                                })
                                .finally(liberarPago);
                        });

                        // Mesas guardadas en el servidor: tras F5 se recuperan y se reabre la que estaba en pantalla
                        cargarMesas({ reabrirRecordada: true });
                    }, 100);
                    break;

                case 'ventas-dia':
                    sectionTitle.textContent = 'Ventas del Día';
                    contentBody.innerHTML = `

      <!-- Tarjeta del Gran Total Global -->
        <div class="card" style="margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center; background: linear-gradient(135deg, var(--color-primario-suave), var(--color-secundario-suave));">
            <h3 style="color: var(--color-texto); margin: 0; font-size: 1.1rem;"> Ventas del Día</h3>
            <span id="total-ventas-dia" style="color: var(--color-primario-texto); font-size: 1.4rem; font-weight: bold;">$0</span>
        </div>

        <!-- Tarjetas de resumen desglosadas por método de pago -->
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 15px; margin-bottom: 20px;">
            <div class="card" style="margin-bottom: 0; padding: 15px; border-left: 4px solid var(--color-secundario-fuerte);">
                <span style="font-size: 0.85rem; color: var(--color-texto-suave); font-weight: 500;">Total Efectivo</span>
                <div id="total-efectivo" style="font-size: 1.3rem; font-weight: bold; color: var(--color-texto); margin-top: 5px;">$0</div>
            </div>
            <div class="card" style="margin-bottom: 0; padding: 15px; border-left: 4px solid var(--color-primario);">
                <span style="font-size: 0.85rem; color: var(--color-texto-suave); font-weight: 500;">Total Transferencia</span>
                <div id="total-transferencia" style="font-size: 1.3rem; font-weight: bold; color: var(--color-texto); margin-top: 5px;">$0</div>
            </div>
            <div class="card" style="margin-bottom: 0; padding: 15px; border-left: 4px solid var(--color-acento);">
                <span style="font-size: 0.85rem; color: var(--color-texto-suave); font-weight: 500;">Total Datáfono</span>
                <div id="total-datafono" style="font-size: 1.3rem; font-weight: bold; color: var(--color-texto); margin-top: 5px;">$0</div>
            </div>
        </div>

      

        <!-- Contenedor de listas desplegables por Método de Pago -->
        <div class="card">
            <h3 style="color: var(--color-texto); margin-bottom: 15px;">Desglose de Facturas por Método de Pago</h3>
            <div id="contenedor-desglose-metodos">
                <p style="padding: 15px; color: var(--color-texto-suave); text-align: center;">Cargando ventas del día...</p>
            </div>
        </div>
    `;

                    function cargarVentasDelDia() {
                        const fechaLocal = new Date().toLocaleDateString('en-CA');

                        fetch(`https://la-micho-heladeria-backend.onrender.com/api/Ventas/PorFecha?fecha=${fechaLocal}`)
                            .then(res => res.json())
                            .then(ventas => {
                                const contenedor = document.getElementById('contenedor-desglose-metodos');
                                const spanTotalDia = document.getElementById('total-ventas-dia');
                                const spanEfectivo = document.getElementById('total-efectivo');
                                const spanTransferencia = document.getElementById('total-transferencia');
                                const spanDatafono = document.getElementById('total-datafono');

                                if (!ventas || ventas.length === 0) {
                                    contenedor.innerHTML = '<p style="padding: 15px; text-align: center; color: var(--color-texto-suave);">No se han registrado ventas el día de hoy.</p>';
                                    spanTotalDia.textContent = '$0';
                                    spanEfectivo.textContent = '$0';
                                    spanTransferencia.textContent = '$0';
                                    spanDatafono.textContent = '$0';
                                    return;
                                }

                                // Clasificamos y calculamos totales por método de pago
                                let grupos = {
                                    'Efectivo': [],
                                    'Transferencia': [],
                                    'Datáfono': []
                                };

                                let totalesGrupo = {
                                    'Efectivo': 0,
                                    'Transferencia': 0,
                                    'Datáfono': 0
                                };

                                let granTotalGlobal = 0;

                                ventas.forEach(venta => {
                                    const hora = venta.fecha ? venta.fecha.split('T')[1].substring(0, 5) : 'N/A';

                                    let totalVenta = 0;
                                    let listaProductosHTML = '<ul style="margin: 0; padding-left: 20px; color: var(--color-texto-suave);">';

                                    if (venta.detalleVenta && venta.detalleVenta.length > 0) {
                                        venta.detalleVenta.forEach(det => {
                                            const subtotal = det.cantidad * det.precioUnitario;
                                            totalVenta += subtotal;
                                            const prodNombre = det.idProductoNavigation ? det.idProductoNavigation.nombre : `ID: ${det.idProducto}`;
                                            listaProductosHTML += `<li style="margin-bottom: 4px;"><strong style="color: var(--color-texto);">${escaparHTML(prodNombre)}</strong> - Cantidad: ${escaparHTML(det.cantidad)} | Subtotal: <span style="color: var(--color-primario-texto);">$${formatearMonto(subtotal)}</span></li>`;
                                        });
                                    }
                                    listaProductosHTML += '</ul>';

                                    // Normalización robusta del método de pago
                                    let metodoOriginal = venta.metodoPago ? venta.metodoPago.trim().toLowerCase() : 'efectivo';
                                    let metodo = 'Efectivo';

                                    if (metodoOriginal.includes('transf') || metodoOriginal.includes('nequi') || metodoOriginal.includes('daviplata')) {
                                        metodo = 'Transferencia';
                                    } else if (metodoOriginal.includes('data') || metodoOriginal.includes('tarj') || metodoOriginal.includes('pos') || metodoOriginal.includes('datáfo')) {
                                        metodo = 'Datáfono';
                                    } else if (metodoOriginal.includes('efect') || metodoOriginal.includes('cash')) {
                                        metodo = 'Efectivo';
                                    } else {
                                        metodo = 'Efectivo';
                                    }

                                    if (!grupos[metodo]) {
                                        grupos[metodo] = [];
                                        totalesGrupo[metodo] = 0;
                                    }

                                    grupos[metodo].push({
                                        id: venta.id,
                                        hora: hora,
                                        total: totalVenta,
                                        productosHTML: listaProductosHTML
                                    });

                                    totalesGrupo[metodo] += totalVenta;
                                    granTotalGlobal += totalVenta;
                                });

                                // Actualizamos las tarjetas superiores
                                spanEfectivo.textContent = `$${formatearMonto(totalesGrupo['Efectivo'])}`;
                                spanTransferencia.textContent = `$${formatearMonto(totalesGrupo['Transferencia'])}`;
                                spanDatafono.textContent = `$${formatearMonto(totalesGrupo['Datáfono'])}`;
                                spanTotalDia.textContent = `$${formatearMonto(granTotalGlobal)}`;

                                // Construimos las listas desplegables principales por método de pago
                                let htmlDesglose = '<div style="display: flex; flex-direction: column; gap: 12px;">';

                                const metodosKeys = Object.keys(grupos);
                                metodosKeys.forEach(metodo => {
                                    const listaVentas = grupos[metodo];
                                    const subtotalMetodo = totalesGrupo[metodo];

                                    let colorBorde = 'var(--color-secundario-fuerte)';
                                    if (metodo === 'Transferencia') colorBorde = 'var(--color-primario)';
                                    if (metodo === 'Datáfono') colorBorde = 'var(--color-acento)';

                                    htmlDesglose += `
                        <details style="background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 8px; overflow: hidden; border-left: 4px solid ${colorBorde};">
                            <summary style="padding: 14px 18px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; font-weight: 600; color: var(--color-texto); user-select: none; background: var(--color-superficie);">
                                <span>${metodo} <span style="font-size: 0.85rem; color: var(--color-texto-suave); font-weight: normal; margin-left: 8px;">(${listaVentas.length} transacciones)</span></span>
                                <span style="color: var(--color-texto); font-size: 1.05rem;">$${formatearMonto(subtotalMetodo)} ▼</span>
                            </summary>
                            <div class="tabla-responsive" style="padding: 15px 20px; border-top: 1px solid var(--color-borde); background: var(--color-fondo);">
                    `;

                                    if (listaVentas.length === 0) {
                                        htmlDesglose += `<p style="color: var(--color-texto-suave); font-size: 0.9rem; margin: 0; text-align: center;">No hay ventas registradas con este método.</p>`;
                                    } else {
                                        htmlDesglose += `
                            <table style="width: 100%; border-collapse: collapse; text-align: left; font-size: 0.9rem;">
                                <thead>
                                    <tr style="color: var(--color-texto-suave); border-bottom: 1px solid var(--color-borde);">
                                        <th style="padding: 8px;">Factura ID</th>
                                        <th style="padding: 8px;">Hora</th>
                                        <th style="padding: 8px; text-align: right;">Valor</th>
                                        <th style="padding: 8px; text-align: center;">Acción</th>
                                    </tr>
                                </thead>
                                <tbody>
                        `;

                                        listaVentas.forEach(item => {
                                            htmlDesglose += `
                                <tr style="border-bottom: 1px solid var(--color-borde);">
                                    <td style="padding: 10px 8px; color: var(--color-texto-suave);">#${item.id}</td>
                                    <td style="padding: 10px 8px; color: var(--color-texto);">${item.hora}</td>
                                    <td style="padding: 10px 8px; text-align: right; font-weight: 600; color: var(--color-exito);">$${formatearMonto(item.total)}</td>
                                    <td style="padding: 10px 8px; text-align: center;">
                                        <button class="btn-desplegar-detalle" data-id="${item.id}" style="background-color: var(--color-secundario); color: var(--color-texto); border: none; padding: 5px 10px; border-radius: 4px; cursor: pointer; font-size: 0.8rem;">Ver Detalle ▼</button>
                                    </td>
                                </tr>
                                <tr id="detalle-factura-${item.id}" style="display: none; background-color: var(--color-fondo); border-bottom: 1px solid var(--color-borde);">
                                    <td colspan="4" style="padding: 12px 15px;">
                                        <div style="font-weight: 600; margin-bottom: 6px; color: var(--color-primario-texto); font-size: 0.85rem;">Productos de la Factura #${item.id}:</div>
                                        ${item.productosHTML}
                                    </td>
                                </tr>
                            `;
                                        });

                                        htmlDesglose += `
                                </tbody>
                            </table>
                            <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--color-borde); font-weight: bold;">
                                <span style="color: var(--color-texto-suave); font-size: 0.9rem;">Subtotal ${metodo}:</span>
                                <span style="color: ${colorBorde};">$${formatearMonto(subtotalMetodo)}</span>
                            </div>
                        `;
                                    }

                                    htmlDesglose += `
                            </div>
                        </details>
                    `;
                                });

                                htmlDesglose += `</div>`;
                                contenedor.innerHTML = htmlDesglose;

                                // Listener independiente para desplegar el detalle de cada factura individual
                                document.querySelectorAll('.btn-desplegar-detalle').forEach(btn => {
                                    btn.addEventListener('click', (e) => {
                                        const facturaId = e.target.getAttribute('data-id');
                                        const filaDetalle = document.getElementById(`detalle-factura-${facturaId}`);

                                        if (filaDetalle.style.display === 'none') {
                                            filaDetalle.style.display = 'table-row';
                                            e.target.textContent = 'Ocultar ▲';
                                            e.target.style.backgroundColor = 'var(--color-secundario-hover)';
                                        } else {
                                            filaDetalle.style.display = 'none';
                                            e.target.textContent = 'Ver Detalle ▼';
                                            e.target.style.backgroundColor = 'var(--color-secundario)';
                                        }
                                    });
                                });

                            })
                            .catch(err => {
                                console.error('Error al cargar ventas:', err);
                                document.getElementById('contenedor-desglose-metodos').innerHTML = '<p style="padding: 15px; color: var(--color-peligro); text-align: center;">Error al cargar el reporte de ventas.</p>';
                            });
                    }

                    cargarVentasDelDia();
                    break;

                case 'producto-mas-vendido':
                    sectionTitle.textContent = 'Producto Más Vendido';
                    contentBody.innerHTML = `
        <div class="grid-2" style="margin-bottom: 20px;">
            <div class="card">
                <h3 style="color: var(--color-texto); margin-bottom: 10px;">🏆 Producto con mayor demanda</h3>
                <div id="contenedor-producto-general" style="margin-top: 15px;">
                    <p style="color: var(--color-texto-suave); text-align: center; padding: 15px;">Cargando general...</p>
                </div>
            </div>
            <div class="card">
                <h3 style="color: var(--color-texto); margin-bottom: 10px;">📅 Más Vendido del Día</h3>
                <div style="margin-top: 10px; margin-bottom: 15px; display: flex; gap: 8px; align-items: center;">
                    <input type="date" id="filtro-fecha-estrella" style="padding: 9px 12px; background: var(--color-fondo); border: 1px solid var(--color-borde); border-radius: 6px; color: var(--color-texto); outline: none; flex: 1;">
                    <button type="button" id="btn-consultar-dia" style="padding: 10px 14px; background-color: var(--color-secundario); color: var(--color-texto); border: none; border-radius: 6px; cursor: pointer; font-weight: 600;">Consultar</button>
                </div>
                <div id="contenedor-producto-diario">
                    <p style="color: var(--color-texto-suave); text-align: center; padding: 15px;">Cargando diario...</p>
                </div>
            </div>
        </div>

        <!-- Nueva Sección: Top 5 Productos más vendidos del día en barras -->
        <div class="card">
            <h3 style="color: var(--color-texto); margin-bottom: 15px;">📊 Top 5 Productos Más Vendidos del Día</h3>
            <div id="contenedor-top5-diario">
                <p style="color: var(--color-texto-suave); text-align: center; padding: 15px;">Cargando gráfico de barras...</p>
            </div>
        </div>
    `;

                    // 1. Producto Estrella General (Histórico)
                    fetch('https://la-micho-heladeria-backend.onrender.com/api/Ventas/ProductoMasVendido')
                        .then(res => res.json())
                        .then(data => {
                            const contenedor = document.getElementById('contenedor-producto-general');
                            const prod = data.producto;
                            if (!prod) {
                                contenedor.innerHTML = '<p style="color: var(--color-texto-suave); text-align: center; padding: 15px;">Sin registros.</p>';
                                return;
                            }
                            contenedor.innerHTML = `
                <div style="background: var(--color-fondo); padding: 18px; border-radius: 8px; border: 1px solid var(--color-borde);">
                    <h4 style="margin: 0 0 6px 0; color: var(--color-texto); font-size: 1.1rem;">${escaparHTML(prod.nombre)}</h4>
                    <p style="margin: 0 0 10px 0; color: var(--color-texto-suave); font-size: 0.9rem;">Categoría: ${escaparHTML(prod.categoria || 'General')}</p>
                    <p style="margin: 0; font-weight: bold; color: var(--color-exito); font-size: 1rem;">Total histórico: ${data.totalUnidadesVendidas} unidades</p>
                </div>
            `;
                        })
                        .catch(() => {
                            document.getElementById('contenedor-producto-general').innerHTML = '<p style="color: var(--color-peligro); text-align: center; padding: 15px;">Sin datos suficientes.</p>';
                        });

                    // 2. Producto Estrella Diario y Top 5 por fecha
                    function cargarEstrellaDiario(fechaStr = '') {
                        let url = 'https://la-micho-heladeria-backend.onrender.com/api/Ventas/ProductoMasVendidoDiario';
                        if (fechaStr) {
                            url += `?fecha=${fechaStr}`;
                        }

                        // Cargar el producto número 1 del día
                        fetch(url)
                            .then(res => {
                                if (!res.ok) throw new Error('Sin ventas');
                                return res.json();
                            })
                            .then(data => {
                                const contenedor = document.getElementById('contenedor-producto-diario');
                                const prod = data.producto;
                                contenedor.innerHTML = `
                    <div style="background: var(--color-fondo); padding: 18px; border-radius: 8px; border: 1px solid var(--color-borde);">
                        <h4 style="margin: 0 0 6px 0; color: var(--color-texto); font-size: 1.1rem;">${escaparHTML(prod.nombre)}</h4>
                        <p style="margin: 0 0 10px 0; color: var(--color-texto-suave); font-size: 0.9rem;">Fecha consultada: ${escaparHTML(data.fechaConsulta)}</p>
                        <p style="margin: 0; font-weight: bold; color: var(--color-primario-texto); font-size: 1rem;">Vendidos hoy: ${data.totalUnidadesVendidas} unidades</p>
                    </div>
                `;
                            })
                            .catch(() => {
                                document.getElementById('contenedor-producto-diario').innerHTML = '<p style="color: var(--color-advertencia-texto); font-size: 0.9rem; text-align: center; padding: 15px;">No hay ventas registradas en esta fecha.</p>';
                            });

                        // Cargar el Top 5 de productos del día en formato de barras
                        // (el backend no tiene endpoint de Top 5: se calcula en el cliente con las ventas de ese día)
                        fetch(`https://la-micho-heladeria-backend.onrender.com/api/Ventas/PorFecha?fecha=${fechaStr}`)
                            .then(res => res.json())
                            .then(ventas => {
                                const contenedorTop5 = document.getElementById('contenedor-top5-diario');

                                if (!ventas || ventas.length === 0) {
                                    contenedorTop5.innerHTML = '<p style="color: var(--color-texto-suave); text-align: center; padding: 15px;">No hay datos de ventas para graficar el Top 5 en esta fecha.</p>';
                                    return;
                                }

                                // Agrupamos unidades vendidas por producto
                                let productosMap = {};
                                ventas.forEach(v => {
                                    if (v.detalleVenta) {
                                        v.detalleVenta.forEach(det => {
                                            const nombreProd = det.idProductoNavigation ? det.idProductoNavigation.nombre : `Producto #${det.idProducto}`;
                                            if (!productosMap[nombreProd]) {
                                                productosMap[nombreProd] = 0;
                                            }
                                            productosMap[nombreProd] += det.cantidad;
                                        });
                                    }
                                });

                                // Convertimos a array y ordenamos de mayor a menor, tomando el Top 5
                                let arrayProductos = Object.keys(productosMap).map(nombre => ({
                                    nombre: nombre,
                                    cantidad: productosMap[nombre]
                                })).sort((a, b) => b.cantidad - a.cantidad).slice(0, 5);

                                if (arrayProductos.length === 0) {
                                    contenedorTop5.innerHTML = '<p style="color: var(--color-texto-suave); text-align: center; padding: 15px;">Sin productos vendidos hoy.</p>';
                                    return;
                                }

                                const maxUnidades = arrayProductos[0].cantidad || 1; // Para calcular el porcentaje de la barra

                                let barrasHTML = '<div style="display: flex; flex-direction: column; gap: 14px;">';
                                arrayProductos.forEach((p, index) => {
                                    const porcentaje = Math.round((p.cantidad / maxUnidades) * 100);

                                    barrasHTML += `
                        <div style="background: var(--color-fondo); padding: 12px 15px; border-radius: 8px; border: 1px solid var(--color-borde);">
                            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 0.95rem;">
                                <span style="font-weight: 600; color: var(--color-texto);"><span style="color: var(--color-primario-texto); margin-right: 6px;">#${index + 1}</span> ${escaparHTML(p.nombre)}</span>
                                <span style="font-weight: bold; color: var(--color-exito);">${p.cantidad} unidades</span>
                            </div>
                            <div style="width: 100%; background: var(--color-secundario-suave); border-radius: 4px; height: 10px; overflow: hidden;">
                                <div style="width: ${porcentaje}%; background: linear-gradient(90deg, var(--color-primario), var(--color-acento)); height: 100%; border-radius: 4px; transition: width 0.4s ease;"></div>
                            </div>
                        </div>
                    `;
                                });
                                barrasHTML += '</div>';

                                contenedorTop5.innerHTML = barrasHTML;
                            })
                            .catch(() => {
                                document.getElementById('contenedor-top5-diario').innerHTML = '<p style="color: var(--color-peligro); text-align: center; padding: 15px;">Error al calcular el Top 5 de productos.</p>';
                            });
                    }

                    setTimeout(() => {

                        if (miRender !== contadorRender) return; // Se dibujó otra sección: no enlazar dos veces
                        const inputFecha = document.getElementById('filtro-fecha-estrella');
                        const fechaLocal = new Date().toLocaleDateString('en-CA');
                        inputFecha.value = fechaLocal;

                        cargarEstrellaDiario(fechaLocal);

                        document.getElementById('btn-consultar-dia').addEventListener('click', () => {
                            cargarEstrellaDiario(inputFecha.value);
                        });
                    }, 100);
                    break;
            }
        });
    });

    // ==========================================
    // CARGA INICIAL (también tras F5): se abre la última sección visitada, o Inicio, y así se
    // ejecutan sus peticiones (productos, clientes, POS, ventas...) en lugar de dejar la pantalla
    // con el mensaje estático de bienvenida.
    // ==========================================
    const enlaceVisible = (seccion) => Array.from(navLinks).find(a =>
        a.getAttribute('data-section') === seccion && a.parentElement.style.display !== 'none');
    const enlaceInicial = enlaceVisible(Sesion.seccionGuardada()) || enlaceVisible('Inicio');
    if (enlaceInicial) {
        enlaceInicial.click();
    }
});

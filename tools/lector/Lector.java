import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.Base64;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;

// Lector de pantalla de Caja TV. Corre dentro del Android aislado con los
// permisos de adb (igual que "uiautomator dump"), pero se queda encendido: así
// no hay que arrancarlo en cada lectura. Solo lee; no toca ni envía nada.
// Entrada: una línea por lectura ("f" = con foto, para recortar carátulas).
// Salida: "<xml en base64> <jpeg en base64>", sin jpeg si no se pidió.
public class Lector {
    private static final int MAX_NODOS = 3000;
    private static int nodos;

    public static void main(String[] args) throws Exception {
        final PrintStream out = System.out;
        Looper.prepareMainLooper(); // Android lo exige aunque aquí no se use
        HandlerThread hilo = new HandlerThread("lector");
        hilo.start();
        Class<?> iface = Class.forName("android.app.IUiAutomationConnection");
        Object con = Class.forName("android.app.UiAutomationConnection").getDeclaredConstructor().newInstance();
        UiAutomation ui = UiAutomation.class.getDeclaredConstructor(Looper.class, iface).newInstance(hilo.getLooper(), con);
        UiAutomation.class.getMethod("connect").invoke(ui);
        AccessibilityServiceInfo info = ui.getServiceInfo();
        info.eventTypes = 0; // no hace falta que las apps avisen de cada cambio
        info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS | AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;
        ui.setServiceInfo(info);
        out.println("LISTO");
        out.flush();
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
        for (String orden; (orden = in.readLine()) != null; ) {
            String xml = "", jpg = "";
            try {
                ui.clearCache(); // sin avisos de cambios, lo guardado estaría viejo
                AccessibilityNodeInfo raiz = ui.getRootInActiveWindow();
                if (raiz != null) {
                    raiz.refresh();
                    StringBuilder sb = new StringBuilder("<hierarchy>");
                    nodos = 0;
                    escribir(sb, raiz, new Rect(0, 0, 1 << 14, 1 << 14), 0);
                    xml = sb.append("</hierarchy>").toString();
                }
            } catch (Throwable t) { xml = ""; }
            try {
                Bitmap b = orden.equals("f") ? ui.takeScreenshot() : null;
                if (b != null) {
                    ByteArrayOutputStream bo = new ByteArrayOutputStream();
                    b.compress(Bitmap.CompressFormat.JPEG, 88, bo);
                    b.recycle();
                    jpg = Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP);
                }
            } catch (Throwable t) { jpg = ""; }
            out.println(Base64.encodeToString(xml.getBytes("UTF-8"), Base64.NO_WRAP) + " " + jpg);
            out.flush();
        }
        System.exit(0);
    }

    private static void escribir(StringBuilder sb, AccessibilityNodeInfo n, Rect padre, int nivel) {
        if (n == null || !n.isVisibleToUser() || nivel > 60 || ++nodos > MAX_NODOS) return;
        Rect r = new Rect();
        n.getBoundsInScreen(r);
        if (nivel > 0 && !r.intersect(padre)) r.setEmpty();
        sb.append("<node");
        attr(sb, "text", n.getText());
        attr(sb, "resource-id", n.getViewIdResourceName());
        attr(sb, "class", n.getClassName());
        if (nivel == 0) attr(sb, "package", n.getPackageName());
        attr(sb, "content-desc", n.getContentDescription());
        if (n.isClickable()) attr(sb, "clickable", "true");
        if (n.isScrollable()) attr(sb, "scrollable", "true");
        if (n.isFocused()) attr(sb, "focused", "true");
        attr(sb, "bounds", "[" + r.left + "," + r.top + "][" + r.right + "," + r.bottom + "]");
        sb.append(">");
        for (int i = 0; i < n.getChildCount(); i++) escribir(sb, n.getChild(i), r, nivel + 1);
        sb.append("</node>");
    }

    private static void attr(StringBuilder sb, String k, CharSequence v) {
        if (v == null || v.length() == 0) return;
        sb.append(' ').append(k).append("=\"");
        for (int i = 0; i < v.length() && i < 4000; i++) {
            char c = v.charAt(i);
            if (c == '&') sb.append("&amp;");
            else if (c == '<') sb.append("&lt;");
            else if (c == '>') sb.append("&gt;");
            else if (c == '"') sb.append("&quot;");
            else if (c >= 32) sb.append(c);
            else sb.append(' ');
        }
        sb.append('"');
    }
}

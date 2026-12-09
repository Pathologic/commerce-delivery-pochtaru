/**
 * PochtaruDelivery
 * 
 * Russian Post Delivery plugin for Commerce 
 *
 * @category    plugin
 * @version     1.0.0
 * @license     http://www.gnu.org/copyleft/gpl.html GNU Public License (GPL)
 * @author      Pathologic (m@xim.name)
 * @internal    @properties &api_token=API Token;text; &index=Sender ZIP;text; &shipment_type=Shipment Type;text; &title=Title;text;Почта России &markup=Delivery Row Markup;text; &data_markup=Delivery Data Markup;text; &cart=Cart Instance;text;products
 * @internal    @events OnCartChanged,OnBeforeOrderProcessing,OnCollectSubtotals,OnInitializeOrderForm,OnManagerBeforeOrderRender,OnRegisterDelivery,OnLoadWebDocument,OnLoadSettings
 * @internal    @modx_category Commerce
 * @internal    @installset base
 */

return require MODX_BASE_PATH . 'assets/plugins/pochtaru/plugin.pochtaru.php';

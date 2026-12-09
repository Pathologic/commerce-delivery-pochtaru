<?php

include_once(MODX_BASE_PATH . 'assets/plugins/pochtaru/src/Plugin.php');
include_once(MODX_BASE_PATH . 'assets/plugins/pochtaru/src/Api.php');
$plugin = new \Pathologic\Pochtaru\Plugin();
$event = evo()->event->name;
if(method_exists($plugin, $event)) {
    $plugin->$event(evo()->event->params);
}

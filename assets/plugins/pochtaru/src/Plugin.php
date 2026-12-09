<?php

namespace Pathologic\Pochtaru;

use DLTemplate;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Route;
use Pathologic\Pochtaru\Api;

class Plugin
{
    public function OnLoadSettings($params)
    {
        Route::prefix('commerce/delivery/pochtaru')->group(function () use ($params) {
            Route::post('select', function (Request $request) use ($params) {
                evo()->invokeEvent('OnWebPageInit');
                $api = new Api($params['api_token']);
                $index = (int) request('index') ?? 0;
                $address = request('address') ?? '';
                if ($index && is_scalar($address) && $address !== '') {
                    $result = $api->getDelivery($params['cart'], [
                        'from'    => $params['index'],
                        'index'   => $index,
                        'address' => $address,
                        'type'    => $params['shipment_type']
                    ]);
                    if ($result) {
                        return ['status' => true, 'data' => $result];
                    }
                }

                return ['status' => false];
            });
        });
    }

    public function OnRegisterDelivery($params)
    {
        $address = $_SESSION['pochtaru_delivery']['address'] ?? '';
        $price = $_SESSION['pochtaru_delivery']['price'] ?? 0;
        $data = DLTemplate::getInstance(evo())->parseChunk($params['data_markup'],
            ['address' => $address, 'price' => $price, 'class' => empty($address) ? 'hide' : '']);
        $processor = ci()->commerce->loadProcessor();
        $current = $processor->getCurrentDelivery() == 'pochtaru_delivery';
        $params['rows']['pochtaru_delivery'] = [
            'title'  => $params['title'],
            'price'  => $price,
            'markup' => DLTemplate::getInstance(evo())->parseChunk($params['markup'],
                ['data' => $data, 'class' => $current ? '' : 'hide'])
        ];
    }

    public function OnCollectSubtotals($params)
    {
        $processor = ci()->commerce->loadProcessor();
        if ($processor->isOrderStarted() && $processor->getCurrentDelivery() == 'pochtaru_delivery' && isset($_SESSION['pochtaru_delivery'])) {
            $price = (float) $_SESSION['pochtaru_delivery']['price'];
            $params['rows']['pochtaru_delivery'] = [
                'title' => $params['title'] . ' (' . $_SESSION['pochtaru_delivery']['address'] . ')',
                'price' => $price
            ];
            $params['total'] += $price;
        }
    }

    public function OnInitializeOrderForm($params)
    {
        $params['config']['rules']['delivery_method']['pochtaru_delivery'] = [
            'function' => function ($FormLister, $value) {
                return $value !== 'pochtaru_delivery' || isset($_SESSION['pochtaru_delivery']);
            },
            'message'  => 'Выберите отделение'
        ];
    }

    public function OnBeforeOrderProcessing($params)
    {
        if ($params['FL']->getField('delivery_method') == 'pochtaru_delivery') {
            $params['FL']->setField('pochtaru_delivery', $_SESSION['pochtaru_delivery']);
        }
    }

    public function OnCartChanged()
    {
        unset($_SESSION['pochtaru_delivery']);
    }

    public function OnManagerBeforeOrderRender($params)
    {
        if (isset($params['order']['fields']['delivery_method']) && $params['order']['fields']['delivery_method'] == 'pochtaru_delivery') {
            $params['groups']['pochtaru_delivery'] = [
                'title'  => 'Почта России',
                'width'  => '50%',
                'fields' => [
                    'id'      => [
                        'title'   => 'Индекс',
                        'content' => function ($data) {
                            return $data['fields']['pochtaru_delivery']['index'];
                        }
                    ],
                    'address' => [
                        'title'   => 'Адрес',
                        'content' => function ($data) {
                            return $data['fields']['pochtaru_delivery']['address'];
                        }
                    ],
                ]
            ];
        }
    }

    public function OnLoadWebDocument($params)
    {
        if (ci()->commerce->getSetting('order_page_id') == evo()->documentIdentifier) {
            evo()->regClientScript('assets/plugins/pochtaru/js/pochtaru.js',
                [
                    'name'    => 'pathologic/pochtaru',
                    'version' => '1.0.0'
                ]);
        }
    }
}

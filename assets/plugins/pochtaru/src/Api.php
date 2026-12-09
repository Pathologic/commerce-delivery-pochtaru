<?php

namespace Pathologic\Pochtaru;

use Illuminate\Support\Facades\Http;

class Api
{
    protected string $token;

    public function __construct($token)
    {
        $this->token = $token;
    }

    public function getDelivery($cart, $location)
    {
        $weight = $this->getCartWeight($cart);
        $amount = $this->getCartAmount($cart);
        $response = Http::withHeaders([
            'Authorization' => 'AccessToken ' . $this->token,
        ])->get('https://tariff.pochta.ru/tariff/v1/calculate', [
            'from'          => $location['from'],
            'to'            => $location['index'],
            'weight'        => $weight,
            'object'        => $location['type'],
            'mail-category' => 'VALUABLE',
            'sumoc'         => $amount
        ]);
        if ($response->successful()) {
            unset($_SESSION['pochtaru_delivery']);
            $response = $response->json();
            if (isset($response['paynds'])) {
                $_SESSION['pochtaru_delivery'] = [
                    'index'   => $location['index'],
                    'address' => e($location['address']),
                    'price'   => round($response['paynds'] / 100),
                ];

                return $_SESSION['pochtaru_delivery'];
            }
        }

        return false;
    }

    protected function getPackages($cart = 'products')
    {
        $packages = [];
        $cart = ci()->carts->getCart($cart);
        foreach ($cart->getItems() as $item) {
            {
                $packages[] = [
                    'quantity' => $item['count'],
                    'length'   => $item['meta']['length'],
                    'width'    => $item['meta']['width'],
                    'height'   => $item['meta']['height']
                ];
            }
        }

        return $packages;
    }

    protected function getCartWeight($instance = 'products')
    {
        $cart = ci()->carts->getCart($instance);
        $weight = 0;
        foreach ($cart->getItems() as $item) {
            $weight += $item['count'] * $item['meta']['weight'];
        }

        return $weight;
    }

    protected function getCartAmount($instance = 'products')
    {
        $cart = ci()->carts->getCart($instance);
        $amount = 0;
        foreach ($cart->getItems() as $item) {
            $amount += $item['count'] * $item['price'];
        }

        return $amount * 100;
    }
}

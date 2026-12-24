// How a page's address is shown: whose site it is, and whether others on the network can read along.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isNotSecure, shownSite } from '../../src/main/core/shown-site.ts'

const shows = (sites: Record<string, [before: string, owner: string]>) => {
  for (const [address, [before, owner]] of Object.entries(sites)) assert.deepEqual(shownSite(address), { before, owner }, address)
}

test('the part of a name somebody registered stands apart from what they put in front of it', () => {
  shows({
    'https://shop.test/basket': ['', 'shop.test'],
    'https://pay.shop.test/': ['pay.', 'shop.test'],
    'https://www.paypal.com.signin.account-check.test/login': ['www.paypal.com.signin.', 'account-check.test'],
    'https://news.example.co.uk/': ['news.', 'example.co.uk'],
    'https://pay.shop.test./': ['pay.', 'shop.test']
  })
})

test('on a host that gives out names, the owner is who got the name, not the host', () => {
  shows({ 'https://paypal.github.io/': ['', 'paypal.github.io'], 'https://docs.paypal.github.io/': ['docs.', 'paypal.github.io'], 'https://github.io/': ['', 'github.io'] })
})

test('www. alone in front of a name is left out', () => {
  shows({ 'https://www.shop.test/': ['', 'shop.test'], 'https://www.pay.shop.test/': ['www.pay.', 'shop.test'] })
})

test('this computer and bare addresses are shown whole, with the port that tells two of them apart', () => {
  shows({ 'http://localhost:5173/': ['', 'localhost:5173'], 'http://192.168.1.20/': ['', '192.168.1.20'], 'http://[::1]:8080/': ['', '[::1]:8080'], 'http://nas/': ['', 'nas'], 'https://pay.shop.test:443/': ['pay.', 'shop.test'], 'https://pay.shop.test:8443/': ['pay.', 'shop.test:8443'] })
})

test('a name with accents that stand clearly above its letters is shown as people write it', () => {
  for (const name of ['münchen', 'élan', 'señor', 'škoda', 'őrség', 'ångström', 'straße', 'smørrebrød', 'œuvre', 'encyclopædia']) shows({ [`https://${name}.test/`]: ['', `${name}.test`] })
  shows({ 'https://kaart.münchen.test/': ['kaart.', 'münchen.test'] })
})

test('a name that could be read as another one is shown as it is sent', () => {
  shows({
    'https://paypaļ.test/': ['', 'xn--paypa-n6a.test'],
    'https://googłe.test/': ['', 'xn--googe-n7a.test'],
    'https://ġoogle.test/': ['', 'xn--oogle-v1a.test'],
    'https://þaypal.test/': ['', 'xn--aypal-vva.test'],
    'https://аррӏе.test/': ['', 'xn--80ak6aa92e.test'],
    'https://пример.münchen.test/': ['xn--e1afmkfd.', 'münchen.test'],
    'https://żółw.münchen.test/': ['xn--w-uga1v8h.', 'münchen.test']
  })
  for (const letter of 'çðþąċďđėęģĥħìíîïĩīĭįıĵķĸĺľŀņŉŋŗşţťŧųż') assert.match(shownSite(`https://pa${letter}pal.test/`)!.owner, /^xn--[a-z\d-]+\.test$/, letter)
})

test('a page that is not on the web has no site to show', () => {
  for (const address of ['', 'about:blank', 'file:///C:/notes.html', 'data:text/html,paypal.com', 'chrome-extension://abc/page.html']) assert.equal(shownSite(address), undefined, address)
})

test('only a web page without encryption, further away than your own network, is not secure', () => {
  for (const address of ['http://shop.test/', 'http://www.example.com/', 'http://8.8.8.8/', 'http://10.shop.test/', 'http://[2001:db8::1]/']) assert.equal(isNotSecure(address), true, address)
  const ownNetwork = ['http://localhost:5173/', 'http://app.localhost/', 'http://127.0.0.1/', 'http://[::1]/', 'http://192.168.1.20/', 'http://10.0.0.4/', 'http://172.20.0.2/', 'http://169.254.8.1/', 'http://[fd12:3456::1]/', 'http://printer.local/', 'http://nas/', 'http://router.lan/', 'http://wiki.corp/', 'http://hub.home.arpa/']
  for (const address of ['https://shop.test/', 'about:blank', '', ...ownNetwork]) assert.equal(isNotSecure(address), false, address)
})

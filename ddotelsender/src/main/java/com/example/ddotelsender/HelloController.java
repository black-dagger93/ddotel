package com.example.ddotelsender;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;

@RestController
public class HelloController {

	private static final Logger log = LoggerFactory.getLogger(HelloController.class);

	private final RestClient receiver;

	public HelloController(@Value("${receiver.url}") String receiverUrl) {
		this.receiver = RestClient.create(receiverUrl);
	}

	@GetMapping("/hello")
	public String hello() {
		log.info("ddotelsender => Handling /hello request");
		return receiver.get().uri("/hello").retrieve().body(String.class);
	}

}
